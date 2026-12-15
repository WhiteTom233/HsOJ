package judge

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/WhiteTom233/HsOJ/judger/internal/cache"
	"github.com/WhiteTom233/HsOJ/judger/internal/client"
	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
	"github.com/WhiteTom233/HsOJ/judger/internal/sandbox"
)

type Config struct {
	WorkDir    string
	CacheBytes int64
}

type Engine struct {
	Config     Config
	Cache      *cache.Cache
	Client     *client.Client
	Sandbox    sandboxRunner
	chunkLocks [64]sync.Mutex
}

type sandboxRunner interface {
	Run(context.Context, string, []string, sandbox.RunLimits) sandbox.RunResult
}

type preparedTest struct {
	InputPath    string
	ExpectedPath string
	TimeMs       int
	MemoryMb     int
}

const maxExpectedBytes = sandbox.MaxOutputBytes

func (e *Engine) loadChunk(ctx context.Context, job *protocol.Job, id string, size int64) ([]byte, error) {
	digest := sha256.Sum256([]byte(id))
	lock := &e.chunkLocks[int(digest[0])%len(e.chunkLocks)]
	lock.Lock()
	defer lock.Unlock()

	cached, _, found, err := e.Cache.GetAlias(id)
	if err != nil {
		return nil, err
	}
	if !found {
		if e.Client == nil {
			return nil, fmt.Errorf("test chunk is missing from cache")
		}
		fetched, hash, err := e.Client.FetchChunk(ctx, job, id)
		if err != nil {
			return nil, err
		}
		if int64(len(fetched)) != size {
			return nil, fmt.Errorf("test chunk length mismatch")
		}
		if err := e.Cache.PutWithHash(fetched, hash); err != nil {
			return nil, err
		}
		if err := e.Cache.SetAlias(id, hash); err != nil {
			return nil, err
		}
		cached = fetched
	}
	if int64(len(cached)) != size {
		return nil, fmt.Errorf("cached test chunk length mismatch")
	}
	return cached, nil
}

func New(cfg Config, c *client.Client, runner *sandbox.Runner) (*Engine, error) {
	if err := os.MkdirAll(cfg.WorkDir, 0700); err != nil {
		return nil, err
	}
	store, err := cache.New(filepath.Join(cfg.WorkDir, "cache"), cfg.CacheBytes)
	if err != nil {
		return nil, err
	}
	return &Engine{Config: cfg, Cache: store, Client: c, Sandbox: runner}, nil
}

func (e *Engine) Run(ctx context.Context, job *protocol.Job) protocol.Result {
	if job.FileIO != nil && !job.FileIO.Valid() {
		return judgeError("Invalid file I/O configuration")
	}
	if job.Testdata == nil && len(job.Tests) == 0 {
		return protocol.Result{Verdict: "JE", Message: "job contains no test data"}
	}
	workspace, err := os.MkdirTemp(e.Config.WorkDir, "job-")
	if err != nil {
		return judgeError("Unable to prepare the judging environment")
	}
	defer os.RemoveAll(workspace)
	testdataDir, err := os.MkdirTemp(e.Config.WorkDir, "cases-")
	if err != nil {
		return judgeError("Unable to prepare the judging environment")
	}
	defer os.RemoveAll(testdataDir)

	if err := os.WriteFile(filepath.Join(workspace, "main.cpp"), []byte(job.Source), 0600); err != nil {
		return judgeError("Unable to prepare the judging environment")
	}
	compile := e.Sandbox.Run(ctx, workspace,
		[]string{"g++", "-std=" + job.Profile.Standard, job.Profile.Optimization, "-pipe", "-s", "-o", "/work/main", "/work/main.cpp"},
		sandbox.RunLimits{WallTime: 30 * time.Second, MemoryMB: 1024, OutputCap: 128 * 1024})
	if compile.TimedOut {
		return protocol.Result{Verdict: "CE", Message: "Compilation timed out"}
	}
	if compile.InfrastructureError || ctx.Err() != nil {
		return judgeError("Judging was interrupted")
	}
	if compile.OutputLimit {
		return protocol.Result{Verdict: "CE", Message: "Compiler output limit exceeded"}
	}
	if compile.ExitCode != 0 {
		return protocol.Result{Verdict: "CE", Message: trimMessage(compile.Stderr)}
	}
	if _, err := os.Stat(filepath.Join(workspace, "main")); err != nil {
		return protocol.Result{Verdict: "CE", Message: "Compiler did not produce an executable"}
	}

	tests, err := e.loadTests(ctx, job, testdataDir)
	if err != nil {
		if ctx.Err() != nil {
			return judgeError("Judging was interrupted")
		}
		return judgeError("Unable to load test data")
	}
	results := make([]protocol.CaseResult, 0, len(tests))
	overall := "AC"
	for _, test := range tests {
		if err := ctx.Err(); err != nil {
			return protocol.Result{Verdict: "JE", Cases: results, Message: "Judging was interrupted"}
		}
		timeMs := firstPositive(test.TimeMs, job.Limits.TimeMs)
		if timeMs <= 0 {
			timeMs = 1000
		}
		memoryMb := firstPositive(test.MemoryMb, job.Limits.MemoryMb)
		if memoryMb <= 0 {
			memoryMb = 128
		}
		var input *os.File
		limits := sandbox.RunLimits{WallTime: time.Duration(timeMs) * time.Millisecond, MemoryMB: memoryMb, OutputCap: maxExpectedBytes, ReadOnlyWorkspace: true}
		if job.FileIO == nil {
			input, err = os.Open(test.InputPath)
			if err != nil {
				return protocol.Result{Verdict: "JE", Cases: results, Message: "Unable to load test data"}
			}
			limits.Stdin = input
		} else {
			limits.FileIO = &sandbox.FileIO{InputPath: test.InputPath, InputName: job.FileIO.Input, OutputName: job.FileIO.Output}
		}
		run := e.Sandbox.Run(ctx, workspace, []string{"/build/main"}, limits)
		if input != nil {
			_ = input.Close()
		}
		if run.InfrastructureError || ctx.Err() != nil {
			if run.OutputFile != nil {
				_ = run.OutputFile.Close()
			}
			return protocol.Result{Verdict: "JE", Cases: results, Message: "Judging was interrupted"}
		}
		verdict, caseMessage := evaluateRun(run, test.ExpectedPath, job.FileIO != nil, timeMs, memoryMb)
		if caseMessage != "" {
			return protocol.Result{Verdict: "JE", Cases: results, Message: caseMessage}
		}
		results = append(results, protocol.CaseResult{
			Verdict: verdict, TimeMs: elapsedMilliseconds(run),
			MemoryKb: run.PeakMemoryBytes / 1024,
		})
		if verdict != "AC" && overall == "AC" {
			overall = verdict
		}
	}
	score := 0
	if len(tests) > 0 {
		passed := 0
		for _, result := range results {
			if result.Verdict == "AC" {
				passed++
			}
		}
		score = passed * 100 / len(tests)
	}
	return protocol.Result{Verdict: overall, Cases: results, Score: score}
}

func (e *Engine) loadTests(ctx context.Context, job *protocol.Job, root string) ([]preparedTest, error) {
	if len(job.Tests) > 0 {
		tests := make([]preparedTest, 0, len(job.Tests))
		for i, test := range job.Tests {
			inputPath := filepath.Join(root, fmt.Sprintf("case-%05d.in", i+1))
			if err := os.WriteFile(inputPath, []byte(test.Input), 0600); err != nil {
				return nil, err
			}
			expectedPath := filepath.Join(root, fmt.Sprintf("case-%05d.out", i+1))
			if err := os.WriteFile(expectedPath, []byte(test.Expected), 0600); err != nil {
				return nil, err
			}
			tests = append(tests, preparedTest{
				InputPath: inputPath, ExpectedPath: expectedPath,
				TimeMs: test.TimeMs, MemoryMb: test.MemoryMb,
			})
		}
		return tests, nil
	}
	if job.Testdata == nil {
		return nil, fmt.Errorf("test data manifest is missing")
	}
	files := make(map[string]string, len(job.Testdata.Files))
	for _, file := range job.Testdata.Files {
		filePath, err := safeTestPath(root, file.Path)
		if err != nil {
			return nil, err
		}
		if err := os.MkdirAll(filepath.Dir(filePath), 0700); err != nil {
			return nil, err
		}
		output, err := os.OpenFile(filePath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0600)
		if err != nil {
			return nil, err
		}
		var writeErr error
		if len(file.Chunks) == 0 {
			data := []byte(file.Content)
			if _, err := e.Cache.Put(data); err != nil {
				writeErr = err
			} else if _, err := output.Write(data); err != nil {
				writeErr = err
			}
		} else {
			for _, chunk := range file.Chunks {
				if writeErr != nil {
					break
				}
				if chunk.Bytes <= 0 || chunk.Bytes > 4*1024*1024 {
					writeErr = fmt.Errorf("invalid test chunk size")
					break
				}
				cached, err := e.loadChunk(ctx, job, chunk.ID, chunk.Bytes)
				if err != nil {
					writeErr = err
					break
				}
				if _, err := output.Write(cached); err != nil {
					writeErr = err
				}
			}
		}
		closeErr := output.Close()
		if writeErr != nil {
			return nil, writeErr
		}
		if closeErr != nil {
			return nil, closeErr
		}
		files[file.Path] = filePath
	}

	tests := make([]preparedTest, 0, 500)
	for _, group := range job.Testdata.Groups {
		for _, test := range group.Cases {
			inputPath, inputOK := files[test.Input]
			outputPath, outputOK := files[test.Output]
			if !inputOK || !outputOK {
				return nil, fmt.Errorf("test data references a missing file")
			}
			tests = append(tests, preparedTest{
				InputPath: inputPath, ExpectedPath: outputPath,
				TimeMs:   firstPositive(test.TimeMs, group.TimeMs),
				MemoryMb: firstPositive(test.MemoryMb, group.MemoryMb),
			})
		}
	}
	if len(tests) == 0 {
		return nil, fmt.Errorf("test data contains no cases")
	}
	return tests, nil
}

func safeTestPath(root, path string) (string, error) {
	if path == "" || strings.Contains(path, "\\") || strings.HasPrefix(path, "/") || strings.Contains(path, ":") {
		return "", fmt.Errorf("unsafe test-data path")
	}
	for _, part := range strings.Split(path, "/") {
		if part == "" || part == "." || part == ".." {
			return "", fmt.Errorf("unsafe test-data path")
		}
	}
	clean := filepath.Clean(filepath.FromSlash(path))
	if clean == "." || clean == ".." || filepath.IsAbs(clean) || strings.HasPrefix(clean, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("unsafe test-data path")
	}
	return filepath.Join(root, clean), nil
}

func firstPositive(a, b int) int {
	if a > 0 {
		return a
	}
	return b
}

func evaluateRun(run sandbox.RunResult, expectedPath string, fileMode bool, timeMs, memoryMb int) (string, string) {
	output := run.OutputFile
	if output != nil {
		defer output.Close()
	}
	switch {
	case run.TimedOut || run.CPUTime > time.Duration(timeMs)*time.Millisecond:
		return "TLE", ""
	case run.OOMKilled || run.MemoryLimit || run.PeakMemoryBytes > int64(memoryMb)*1024*1024:
		return "MLE", ""
	case run.OutputLimit:
		return "OLE", ""
	case run.ExitCode != 0:
		return "RE", ""
	}
	info, err := os.Stat(expectedPath)
	if err != nil {
		return "", "Unable to load expected output"
	}
	if info.Size() > maxExpectedBytes {
		return "", "Expected output exceeds the 1 GiB limit"
	}
	if fileMode && output == nil {
		return "WA", ""
	}
	var actualData []byte
	if output != nil {
		actualInfo, err := output.Stat()
		if err != nil {
			return "", "Unable to read program output"
		}
		if !actualInfo.Mode().IsRegular() {
			return "", "Unable to read program output"
		}
		if actualInfo.Size() > maxExpectedBytes {
			return "OLE", ""
		}
		if actualInfo.Size() > 0 {
			actualData, err = syscall.Mmap(int(output.Fd()), 0, int(actualInfo.Size()), syscall.PROT_READ, syscall.MAP_PRIVATE)
			if err != nil {
				return "", "Unable to read program output"
			}
			defer syscall.Munmap(actualData)
		}
	} else {
		actualData = run.Stdout
		if int64(len(actualData)) > maxExpectedBytes {
			return "OLE", ""
		}
	}
	matched, err := equalOutputFile(actualData, expectedPath, info.Size())
	if err != nil {
		return "", "Unable to read program output"
	}
	if matched {
		return "AC", ""
	}
	return "WA", ""
}

func equalOutputFile(actualData []byte, expectedPath string, expectedSize int64) (bool, error) {
	if expectedSize > maxExpectedBytes {
		return false, nil
	}
	expected, err := os.Open(expectedPath)
	if err != nil {
		return false, err
	}
	defer expected.Close()
	var expectedData []byte
	if expectedSize > 0 {
		expectedData, err = syscall.Mmap(int(expected.Fd()), 0, int(expectedSize), syscall.PROT_READ, syscall.MAP_PRIVATE)
		if err != nil {
			return false, err
		}
		defer syscall.Munmap(expectedData)
	}
	return sameAnswer(actualData, expectedData), nil
}

func judgeError(message string) protocol.Result {
	return protocol.Result{Verdict: "JE", Message: message}
}

func trimMessage(data []byte) string {
	message := strings.TrimSpace(string(data))
	if len(message) > 1000 {
		message = message[:1000]
	}
	return message
}

func elapsedMilliseconds(run sandbox.RunResult) int64 {
	elapsed := run.CPUTime
	if elapsed <= 0 {
		elapsed = run.WallTime
	}
	if elapsed <= 0 {
		return 0
	}
	ms := int64((elapsed + time.Millisecond/2) / time.Millisecond)
	if ms < 1 {
		return 1
	}
	return ms
}
