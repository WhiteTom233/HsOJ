package judge

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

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
	Config  Config
	Cache   *cache.Cache
	Client  *client.Client
	Sandbox *sandbox.Runner
}

type preparedTest struct {
	InputPath       string
	Expected        string
	ExpectedTooLarge bool
	TimeMs          int
	MemoryMb        int
}

const maxExpectedBytes = 64 * 1024 * 1024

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
	if job.Testdata == nil && len(job.Tests) == 0 {
		return protocol.Result{Verdict: "JE", Message: "job contains no test data"}
	}
	workspace, err := os.MkdirTemp(e.Config.WorkDir, "job-")
	if err != nil {
		return protocol.Result{Verdict: "JE", Message: err.Error()}
	}
	defer os.RemoveAll(workspace)
	testdataDir, err := os.MkdirTemp(e.Config.WorkDir, "cases-")
	if err != nil {
		return protocol.Result{Verdict: "JE", Message: err.Error()}
	}
	defer os.RemoveAll(testdataDir)

	if err := os.WriteFile(filepath.Join(workspace, "main.cpp"), []byte(job.Source), 0600); err != nil {
		return protocol.Result{Verdict: "JE", Message: err.Error()}
	}
	compile := e.Sandbox.Run(ctx, workspace,
		[]string{"g++", "-std=" + job.Profile.Standard, job.Profile.Optimization, "-pipe", "-s", "-o", "/work/main", "/work/main.cpp"},
		sandbox.RunLimits{WallTime: 30 * time.Second, MemoryMB: 1024, OutputCap: 128 * 1024})
	if compile.TimedOut {
		return protocol.Result{Verdict: "CE", Message: "Compilation timed out"}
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
		return protocol.Result{Verdict: "JE", Message: err.Error()}
	}
	results := make([]protocol.CaseResult, 0, len(tests))
	overall := "AC"
	for _, test := range tests {
		if err := ctx.Err(); err != nil {
			return protocol.Result{Verdict: "JE", Cases: results, Message: err.Error()}
		}
		timeMs := firstPositive(test.TimeMs, job.Limits.TimeMs)
		if timeMs <= 0 {
			timeMs = 1000
		}
		memoryMb := firstPositive(test.MemoryMb, job.Limits.MemoryMb)
		if memoryMb <= 0 {
			memoryMb = 128
		}
		input, err := os.Open(test.InputPath)
		if err != nil {
			return protocol.Result{Verdict: "JE", Cases: results, Message: err.Error()}
		}
		run := e.Sandbox.Run(ctx, workspace, []string{"/build/main"}, sandbox.RunLimits{
			WallTime: time.Duration(timeMs) * time.Millisecond,
			MemoryMB: memoryMb, OutputCap: maxExpectedBytes,
			Stdin: input, ReadOnlyWorkspace: true,
		})
		_ = input.Close()
		verdict := "AC"
		switch {
		case run.TimedOut:
			verdict = "TLE"
		case run.OOMKilled || run.PeakMemoryBytes > int64(memoryMb)*1024*1024:
			verdict = "MLE"
		case run.OutputLimit:
			verdict = "OLE"
		case run.ExitCode != 0:
			verdict = "RE"
		case test.ExpectedTooLarge || !equalOutput(string(run.Stdout), test.Expected):
			verdict = "WA"
		}
		results = append(results, protocol.CaseResult{
			Verdict: verdict, TimeMs: run.WallTime.Milliseconds(),
			MemoryKb: run.PeakMemoryBytes / 1024,
		})
		if verdict != "AC" && overall == "AC" {
			overall = verdict
		}
	}
	return protocol.Result{Verdict: overall, Cases: results}
}

func (e *Engine) loadTests(ctx context.Context, job *protocol.Job, root string) ([]preparedTest, error) {
	if len(job.Tests) > 0 {
		tests := make([]preparedTest, 0, len(job.Tests))
		for i, test := range job.Tests {
			inputPath := filepath.Join(root, fmt.Sprintf("case-%05d.in", i+1))
			if err := os.WriteFile(inputPath, []byte(test.Input), 0600); err != nil {
				return nil, err
			}
			expectedTooLarge := len(test.Expected) > maxExpectedBytes
			expected := test.Expected
			if expectedTooLarge {
				expected = ""
			}
			tests = append(tests, preparedTest{
				InputPath: inputPath, Expected: expected, ExpectedTooLarge: expectedTooLarge,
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
				cached, _, found, err := e.Cache.GetAlias(chunk.ID)
				if err != nil {
					writeErr = err
					break
				}
				if !found {
					if e.Client == nil {
						writeErr = fmt.Errorf("test chunk is missing from cache")
						break
					}
					fetched, hash, err := e.Client.FetchChunk(ctx, job, chunk.ID)
					if err != nil {
						writeErr = err
						break
					}
					if int64(len(fetched)) != chunk.Bytes {
						writeErr = fmt.Errorf("test chunk length mismatch")
						break
					}
					if err := e.Cache.PutWithHash(fetched, hash); err != nil {
						writeErr = err
						break
					}
					if err := e.Cache.SetAlias(chunk.ID, hash); err != nil {
						writeErr = err
						break
					}
					cached = fetched
				}
				if int64(len(cached)) != chunk.Bytes {
					writeErr = fmt.Errorf("cached test chunk length mismatch")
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
			info, err := os.Stat(outputPath)
			if err != nil {
				return nil, err
			}
			expectedTooLarge := info.Size() > maxExpectedBytes
			var expected string
			if !expectedTooLarge {
				data, err := os.ReadFile(outputPath)
				if err != nil {
					return nil, err
				}
				expected = string(data)
			}
			tests = append(tests, preparedTest{
				InputPath: inputPath, Expected: expected, ExpectedTooLarge: expectedTooLarge,
				TimeMs: firstPositive(test.TimeMs, group.TimeMs),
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

func equalOutput(actual, expected string) bool {
	return normalize(actual) == normalize(expected)
}

func normalize(value string) string {
	value = strings.ReplaceAll(value, "\r\n", "\n")
	value = strings.ReplaceAll(value, "\r", "\n")
	value = strings.ReplaceAll(value, "\u2028", "\n")
	value = strings.ReplaceAll(value, "\u2029", "\n")
	lines := strings.Split(value, "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], " \t")
	}
	return strings.TrimRightFunc(strings.Join(lines, "\n"), unicode.IsSpace)
}

func trimMessage(data []byte) string {
	message := strings.TrimSpace(string(data))
	if len(message) > 1000 {
		message = message[:1000]
	}
	return message
}
