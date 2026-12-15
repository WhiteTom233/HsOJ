package sandbox

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
)

type Config struct {
	Bwrap       string
	CgroupRoot  string
	NativeGuard string
}

type Runner struct {
	config Config
}

type RunLimits struct {
	WallTime          time.Duration
	MemoryMB          int
	OutputCap         int64
	Stdin             io.Reader
	ReadOnlyWorkspace bool
	FileIO            *FileIO
}

type RunResult struct {
	ExitCode            int
	Signal              string
	TimedOut            bool
	OutputLimit         bool
	WallTime            time.Duration
	CPUTime             time.Duration
	PeakMemoryBytes     int64
	OOMKilled           bool
	MemoryLimit         bool
	InfrastructureError bool
	Stdout              []byte
	Stderr              []byte
	OutputFile          *os.File
}

type launchSpec struct {
	Bwrap             string   `json:"bwrap"`
	CgroupPath        string   `json:"cgroupPath"`
	Workspace         string   `json:"workspace"`
	ReadOnlyWorkspace bool     `json:"readOnlyWorkspace"`
	FileIO            *FileIO  `json:"fileIO,omitempty"`
	OutputLimitBytes  int64    `json:"outputLimitBytes,omitempty"`
	OutputPath        string   `json:"outputPath,omitempty"`
	Args              []string `json:"args"`
}

type limitedBuffer struct {
	buf       bytes.Buffer
	max       int
	truncated bool
	onLimit   func()
	once      sync.Once
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	n := len(p)
	remaining := b.max - b.buf.Len()
	if remaining > 0 {
		if remaining > n {
			remaining = n
		}
		_, _ = b.buf.Write(p[:remaining])
	}
	if remaining < n {
		b.truncated = true
		if b.onLimit != nil {
			b.once.Do(b.onLimit)
		}
	}
	return n, nil
}

func (b *limitedBuffer) Bytes() []byte {
	return append([]byte(nil), b.buf.Bytes()...)
}

func New(cfg Config) (*Runner, error) {
	if cfg.NativeGuard != "" {
		if !filepath.IsAbs(cfg.NativeGuard) {
			return nil, fmt.Errorf("native guard path must be absolute")
		}
		st, err := os.Stat(cfg.NativeGuard)
		if err != nil {
			return nil, err
		}
		if st.IsDir() || st.Mode()&0111 == 0 {
			return nil, fmt.Errorf("native guard is not executable")
		}
		return &Runner{config: cfg}, nil
	}
	if cfg.Bwrap == "" {
		cfg.Bwrap = "bwrap"
	}
	path, err := exec.LookPath(cfg.Bwrap)
	if err != nil {
		return nil, fmt.Errorf("bubblewrap executable not found: %w", err)
	}
	cfg.Bwrap = path
	if cfg.CgroupRoot == "" {
		cfg.CgroupRoot, err = DefaultCgroupRoot()
		if err != nil {
			return nil, err
		}
	}
	return &Runner{config: cfg}, nil
}

func (r *Runner) Check() error {
	if r.config.NativeGuard != "" {
		return r.nativeCheck()
	}
	workspace, err := os.MkdirTemp("", "hsoj-sandbox-check-")
	if err != nil {
		return fmt.Errorf("create sandbox self-test workspace: %w", err)
	}
	defer os.RemoveAll(workspace)
	result := r.Run(context.Background(), workspace, []string{"/usr/bin/true"}, RunLimits{
		WallTime: 5 * time.Second, MemoryMB: 64, OutputCap: 4096,
	})
	if result.InfrastructureError {
		return fmt.Errorf("sandbox self-test infrastructure failure: %s", strings.TrimSpace(string(result.Stderr)))
	}
	if result.TimedOut || result.OutputLimit || result.OOMKilled || result.ExitCode != 0 {
		return fmt.Errorf("sandbox self-test failed: exit=%d timeout=%t output_limit=%t oom=%t signal=%s: %s",
			result.ExitCode, result.TimedOut, result.OutputLimit, result.OOMKilled, result.Signal, strings.TrimSpace(string(result.Stderr)))
	}
	return nil
}

func (r *Runner) Run(ctx context.Context, workspace string, args []string, limits RunLimits) RunResult {
	if limits.FileIO != nil {
		if !limits.ReadOnlyWorkspace || len(args) != 1 || args[0] != "/build/main" {
			return RunResult{ExitCode: -1, Stderr: []byte("file IO requires read-only /build/main execution"), InfrastructureError: true}
		}
		if !(protocol.FileIO{Input: limits.FileIO.InputName, Output: limits.FileIO.OutputName}).Valid() {
			return RunResult{ExitCode: -1, Stderr: []byte("invalid file IO names"), InfrastructureError: true}
		}
		input, err := filepath.Abs(limits.FileIO.InputPath)
		if err != nil {
			return RunResult{ExitCode: -1, Stderr: []byte(err.Error()), InfrastructureError: true}
		}
		st, err := os.Lstat(input)
		if err != nil || !st.Mode().IsRegular() {
			return RunResult{ExitCode: -1, Stderr: []byte("invalid file IO input"), InfrastructureError: true}
		}
		copy := *limits.FileIO
		copy.InputPath = input
		limits.FileIO = &copy
	}
	if r.config.NativeGuard != "" {
		return r.runNative(ctx, workspace, args, limits)
	}
	started := time.Now()
	if limits.MemoryMB < 32 {
		limits.MemoryMB = 32
	}
	if limits.OutputCap <= 0 {
		limits.OutputCap = 64 * 1024
	}
	if limits.WallTime <= 0 {
		limits.WallTime = 30 * time.Second
	}
	workspace, err := filepath.Abs(workspace)
	if err != nil {
		return RunResult{ExitCode: -1, WallTime: time.Since(started), Stderr: []byte(err.Error()), InfrastructureError: true}
	}
	var outputFile *os.File
	outputPath := ""
	if limits.FileIO != nil {
		outputFile, err = os.CreateTemp("", "hsoj-output-*")
		if err != nil {
			return RunResult{ExitCode: -1, WallTime: time.Since(started), Stderr: []byte(err.Error()), InfrastructureError: true}
		}
		outputPath = outputFile.Name()
		defer os.Remove(outputPath)
		defer func() {
			if outputFile != nil {
				_ = outputFile.Close()
			}
		}()
		// The epoch mtime distinguishes a missing contestant output from the pre-created empty file.
		if err := os.Chtimes(outputPath, time.Unix(0, 0), time.Unix(0, 0)); err != nil {
			return RunResult{ExitCode: -1, WallTime: time.Since(started), Stderr: []byte(err.Error()), InfrastructureError: true}
		}
	}
	idBytes := make([]byte, 16)
	if _, err := rand.Read(idBytes); err != nil {
		return RunResult{ExitCode: -1, WallTime: time.Since(started), Stderr: []byte(err.Error()), InfrastructureError: true}
	}
	id := fmt.Sprintf("%x", idBytes)
	cgroupPath, err := createCgroup(r.config.CgroupRoot, id, int64(limits.MemoryMB)*1024*1024, 64)
	if err != nil {
		return RunResult{ExitCode: -1, WallTime: time.Since(started), Stderr: []byte(err.Error()), InfrastructureError: true}
	}
	defer cleanupCgroup(cgroupPath)

	outputLimitBytes := int64(0)
	if limits.FileIO != nil {
		outputLimitBytes = limits.OutputCap
	}
	spec := launchSpec{Bwrap: r.config.Bwrap, CgroupPath: cgroupPath, Workspace: workspace, ReadOnlyWorkspace: limits.ReadOnlyWorkspace, Args: args, FileIO: limits.FileIO, OutputLimitBytes: outputLimitBytes, OutputPath: outputPath}
	encoded, err := json.Marshal(spec)
	if err != nil {
		return RunResult{ExitCode: -1, WallTime: time.Since(started), Stderr: []byte(err.Error()), InfrastructureError: true}
	}
	executable, err := os.Executable()
	if err != nil {
		return RunResult{ExitCode: -1, WallTime: time.Since(started), Stderr: []byte(err.Error()), InfrastructureError: true}
	}
	runCtx, cancel := context.WithTimeout(ctx, limits.WallTime)
	defer cancel()
	cmd := exec.CommandContext(runCtx, executable, "__sandbox", base64.RawURLEncoding.EncodeToString(encoded))
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/tmp", "TMPDIR=/tmp", "LANG=C", "LC_ALL=C"}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		killCgroup(cgroupPath)
		if cmd.Process == nil {
			return nil
		}
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if err == syscall.ESRCH {
			return nil
		}
		return err
	}
	cmd.WaitDelay = 2 * time.Second
	limitOutput := func() { killCgroup(cgroupPath) }
	stdout := &limitedBuffer{max: int(limits.OutputCap), onLimit: limitOutput}
	stderr := &limitedBuffer{max: int(limits.OutputCap), onLimit: limitOutput}
	if limits.FileIO == nil {
		cmd.Stdout = stdout
		cmd.Stdin = limits.Stdin
	}
	cmd.Stderr = stderr
	statusReader, statusWriter, err := os.Pipe()
	if err != nil {
		return RunResult{ExitCode: -1, WallTime: time.Since(started), Stderr: []byte(err.Error()), InfrastructureError: true}
	}
	defer statusReader.Close()
	cmd.ExtraFiles = []*os.File{statusWriter}

	err = cmd.Start()
	_ = statusWriter.Close()
	if err == nil {
		err = cmd.Wait()
	} else {
		wall := time.Since(started)
		return RunResult{ExitCode: -1, WallTime: wall, Stderr: []byte(err.Error()), InfrastructureError: true}
	}
	wall := time.Since(started)
	stats := readCgroupStats(cgroupPath)
	statusJSON, statusErr := io.ReadAll(statusReader)
	var bwrapStatus struct {
		ExitCode *int `json:"exit-code"`
	}
	if statusErr == nil {
		var found bool
		for _, line := range strings.Split(string(statusJSON), "\n") {
			if strings.TrimSpace(line) == "" {
				continue
			}
			var candidate struct {
				ExitCode *int `json:"exit-code"`
			}
			if err := json.Unmarshal([]byte(line), &candidate); err != nil {
				statusErr = err
				break
			}
			if candidate.ExitCode != nil {
				bwrapStatus = candidate
				found = true
			}
		}
		if !found && statusErr == nil {
			statusErr = fmt.Errorf("bubblewrap status did not contain child exit result")
		}
	}
	result := RunResult{
		ExitCode: 0, WallTime: wall, CPUTime: time.Duration(stats.cpuUsec) * time.Microsecond,
		PeakMemoryBytes: stats.peakMemory, OOMKilled: stats.oomKills > 0,
		OutputLimit: stdout.truncated || stderr.truncated,
		Stdout:      stdout.Bytes(), Stderr: stderr.Bytes(),
		TimedOut:            runCtx.Err() == context.DeadlineExceeded,
		InfrastructureError: statusErr != nil || bwrapStatus.ExitCode == nil,
	}
	if bwrapStatus.ExitCode != nil {
		result.ExitCode = *bwrapStatus.ExitCode
	}
	if err != nil {
		result.ExitCode = -1
		if exitErr, ok := err.(*exec.ExitError); ok {
			result.ExitCode = exitErr.ExitCode()
			if status, ok := exitErr.Sys().(syscall.WaitStatus); ok && status.Signaled() {
				result.Signal = status.Signal().String()
				if limits.FileIO != nil && status.Signal() == syscall.SIGXFSZ {
					result.OutputLimit = true
				}
			}
		} else {
			result.Stderr = append(result.Stderr, []byte(err.Error())...)
			result.InfrastructureError = !result.TimedOut && !result.OutputLimit && !result.OOMKilled
		}
	}
	if result.TimedOut || result.OutputLimit || result.OOMKilled {
		result.InfrastructureError = false
	}
	if limits.FileIO != nil && !result.InfrastructureError && !result.TimedOut {
		info, statErr := outputFile.Stat()
		if statErr != nil {
			result.InfrastructureError = true
			result.Stderr = append(result.Stderr, []byte("\noutput file stat: "+statErr.Error())...)
		} else if info.Size() > limits.OutputCap {
			result.OutputLimit = true
		} else if info.ModTime().After(time.Unix(0, 0)) {
			if _, seekErr := outputFile.Seek(0, io.SeekStart); seekErr != nil {
				result.InfrastructureError = true
				result.Stderr = append(result.Stderr, []byte("\noutput file seek: "+seekErr.Error())...)
			} else {
				result.OutputFile = outputFile
				outputFile = nil
			}
		}
	}
	return result
}

func Launch(encoded string) error {
	data, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return err
	}
	var spec launchSpec
	if err := json.Unmarshal(data, &spec); err != nil {
		return err
	}
	if spec.CgroupPath == "" || spec.Workspace == "" || len(spec.Args) == 0 {
		return fmt.Errorf("invalid sandbox launch specification")
	}
	if err := os.WriteFile(filepath.Join(spec.CgroupPath, "cgroup.procs"), []byte(fmt.Sprint(os.Getpid())), 0600); err != nil {
		return fmt.Errorf("join job cgroup: %w", err)
	}
	if err := applyRlimits(spec.OutputLimitBytes); err != nil {
		return fmt.Errorf("apply process limits: %w", err)
	}
	args := []string{"--die-with-parent", "--new-session", "--unshare-all", "--hostname", "hsoj-sandbox"}
	const statusFD = 3
	args = append(args, "--json-status-fd", fmt.Sprint(statusFD))
	args = appendSystemMount(args, "/usr", "/usr")
	args = appendSystemMount(args, "/bin", "/bin")
	args = appendSystemMount(args, "/sbin", "/sbin")
	args = appendSystemMount(args, "/lib", "/lib")
	args = appendSystemMount(args, "/lib64", "/lib64")
	args = append(args, "--dir", "/etc")
	args = appendSystemMount(args, "/etc/ld.so.cache", "/etc/ld.so.cache")
	args = append(args, "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp")
	if spec.ReadOnlyWorkspace {
		args = append(args, "--dir", "/build", "--ro-bind", filepath.Join(spec.Workspace, "main"), "/build/main", "--tmpfs", "/work")
		if spec.FileIO != nil {
			args = append(args, "--ro-bind", spec.FileIO.InputPath, filepath.Join("/work", spec.FileIO.InputName), "--bind", spec.OutputPath, filepath.Join("/work", spec.FileIO.OutputName))
		}
	} else {
		args = append(args, "--bind", spec.Workspace, "/work")
	}
	args = append(args, "--chdir", "/work", "--clearenv")
	args = append(args,
		"--setenv", "PATH", "/usr/bin:/bin",
		"--setenv", "HOME", "/tmp",
		"--setenv", "TMPDIR", "/tmp",
		"--setenv", "LANG", "C",
		"--setenv", "LC_ALL", "C",
	)
	args = appendCapabilityDrops(args)
	args = append(args, "--")
	args = append(args, spec.Args...)
	return syscall.Exec(spec.Bwrap, append([]string{spec.Bwrap}, args...), []string{
		"PATH=/usr/bin:/bin", "HOME=/tmp", "TMPDIR=/tmp", "LANG=C", "LC_ALL=C",
	})
}

func applyRlimits(fileCap int64) error {
	fsize := uint64(64 * 1024 * 1024)
	if fileCap > 0 {
		fsize = uint64(fileCap + 1)
	}
	limits := []struct {
		resource int
		value    uint64
	}{
		{syscall.RLIMIT_FSIZE, fsize},
		{syscall.RLIMIT_CORE, 0},
		{syscall.RLIMIT_NOFILE, 64},
	}
	for _, item := range limits {
		limit := &syscall.Rlimit{Cur: item.value, Max: item.value}
		if err := syscall.Setrlimit(item.resource, limit); err != nil {
			return err
		}
	}
	return nil
}

func appendCapabilityDrops(args []string) []string {
	return append(args, "--cap-drop", "ALL")
}

func appendSystemMount(args []string, source, destination string) []string {
	info, err := os.Lstat(source)
	if err != nil {
		return args
	}
	if info.Mode()&os.ModeSymlink != 0 {
		target, err := os.Readlink(source)
		if err == nil {
			if filepath.IsAbs(target) {
				target = strings.TrimLeft(filepath.ToSlash(target), "/")
			}
			return append(args, "--symlink", filepath.ToSlash(target), destination)
		}
	}
	return append(args, "--ro-bind-try", source, destination)
}
