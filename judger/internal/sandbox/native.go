package sandbox

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type nativeStatus struct {
	ExitCode    int   `json:"exitCode"`
	Signal      int   `json:"signal"`
	CPUUs       int64 `json:"cpuUs"`
	PeakKb      int64 `json:"peakKb"`
	TimedOut    bool  `json:"timedOut"`
	OutputLimit bool  `json:"outputLimit"`
	OOMKilled   bool  `json:"oomKilled"`
}

// nativeAllocationFailure is only a best-effort hint: RLIMIT_AS can reject
// allocations without cgroup OOM accounting. Trusting this diagnostic for
// scoring would be unsafe, so it recognizes only GCC's exact uncaught
// std::bad_alloc message on abnormal termination; plain segfaults do not match.
func nativeAllocationFailure(signal int, stderr []byte) bool {
	return (signal == int(syscall.SIGABRT) || signal == int(syscall.SIGSEGV)) && strings.Contains(string(stderr), "terminate called after throwing an instance of 'std::bad_alloc'")
}

func parseNativeStatus(raw []byte) (nativeStatus, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nativeStatus{}, err
	}
	keys := []string{"exitCode", "signal", "cpuUs", "peakKb", "timedOut", "outputLimit", "oomKilled"}
	for _, key := range keys {
		value, ok := fields[key]
		if !ok || string(value) == "null" {
			return nativeStatus{}, fmt.Errorf("missing status field %s", key)
		}
	}
	var status nativeStatus
	if err := json.Unmarshal(raw, &status); err != nil {
		return status, err
	}
	if status.ExitCode < 0 || status.Signal < 0 || status.CPUUs < 0 || status.PeakKb < 0 {
		return nativeStatus{}, fmt.Errorf("negative status value")
	}
	return status, nil
}

func (r *Runner) nativeCheck() error {
	w, e := os.MkdirTemp("", "hsoj-native-check-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(w)
	const fixture = `#include <cstdio>
#include <cstdlib>
#include <sys/socket.h>
#include <netinet/in.h>
#include <unistd.h>
int main() {
  int a = 0, b = 0;
  if (std::scanf("%d %d", &a, &b) != 2 || a + b != 5) return 1;
  if (access("/work/main.cpp", F_OK) == 0 || access("/proc", F_OK) == 0) return 2;
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd >= 0) { close(fd); return 3; }
  if (std::getenv("HSOJ_NODE_TOKEN") != nullptr) return 4;
  std::printf("5\n");
  return 0;
}`
	if e = os.WriteFile(filepath.Join(w, "main.cpp"), []byte(fixture), 0600); e != nil {
		return e
	}
	c := r.Run(context.Background(), w, []string{"g++", "-std=c++17", "-o", "/work/main", "/work/main.cpp"}, RunLimits{WallTime: 30 * time.Second, MemoryMB: 256, OutputCap: 4096})
	if c.InfrastructureError || c.TimedOut || c.OutputLimit || c.ExitCode != 0 {
		return fmt.Errorf("native compile check failed: %s", c.Stderr)
	}
	x := r.Run(context.Background(), w, []string{"/build/main"}, RunLimits{WallTime: 5 * time.Second, MemoryMB: 64, OutputCap: 4096, ReadOnlyWorkspace: true, Stdin: strings.NewReader("2 3\n")})
	if x.InfrastructureError || x.TimedOut || x.OutputLimit || x.ExitCode != 0 || string(x.Stdout) != "5\n" {
		return fmt.Errorf("native run check failed: exit=%d timeout=%t outputLimit=%t stdout=%q stderr=%s", x.ExitCode, x.TimedOut, x.OutputLimit, x.Stdout, x.Stderr)
	}
	return nil
}
func (r *Runner) runNative(ctx context.Context, workspace string, args []string, l RunLimits) RunResult {
	start := time.Now()
	fail := func(e error) RunResult {
		return RunResult{ExitCode: -1, WallTime: time.Since(start), Stderr: []byte(e.Error()), InfrastructureError: true}
	}
	if len(args) == 0 {
		return fail(fmt.Errorf("empty command"))
	}
	if l.WallTime <= 0 {
		l.WallTime = 30 * time.Second
	}
	if l.MemoryMB < 32 {
		l.MemoryMB = 32
	}
	if l.OutputCap <= 0 {
		l.OutputCap = 64 << 10
	}
	w, e := filepath.Abs(workspace)
	if e != nil {
		return fail(e)
	}
	st, e := os.Stat(w)
	if e != nil || !st.IsDir() {
		return fail(fmt.Errorf("invalid workspace"))
	}
	root, e := os.MkdirTemp("", "hsoj-root-")
	if e != nil {
		return fail(e)
	}
	defer os.RemoveAll(root)
	mode := "compile"
	if l.ReadOnlyWorkspace {
		mode = "run"
	}
	mem := strconv.Itoa(l.MemoryMB)
	output := strconv.FormatInt(l.OutputCap, 10)
	ms := strconv.FormatInt(l.WallTime.Milliseconds(), 10)
	timeout := l.WallTime
	if l.ReadOnlyWorkspace {
		timeout = 3*timeout + time.Second
	}
	runctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	argv := append([]string{"--user", "--map-root-user", "--mount", "--net", "--ipc", "--uts", "--pid", "--fork", "--kill-child", r.config.NativeGuard, root, w, mode, ms, mem, output}, args...)
	cmd := exec.CommandContext(runctx, "/usr/bin/unshare", argv...)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/tmp", "TMPDIR=/tmp", "LANG=C", "LC_ALL=C"}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	cmd.WaitDelay = 2 * time.Second
	out := &limitedBuffer{max: int(l.OutputCap)}
	errout := &limitedBuffer{max: int(l.OutputCap)}
	out.onLimit = func() { _ = cmd.Cancel() }
	errout.onLimit = func() { _ = cmd.Cancel() }
	cmd.Stdout = out
	cmd.Stderr = errout
	cmd.Stdin = l.Stdin
	pr, pw, e := os.Pipe()
	if e != nil {
		return fail(e)
	}
	defer pr.Close()
	cmd.ExtraFiles = []*os.File{pw}
	e = cmd.Start()
	pw.Close()
	if e != nil {
		return fail(e)
	}
	e = cmd.Wait()
	wall := time.Since(start)
	if out.truncated || errout.truncated {
		return RunResult{ExitCode: -1, WallTime: wall, OutputLimit: true, Stdout: out.Bytes(), Stderr: errout.Bytes()}
	}
	raw, re := io.ReadAll(io.LimitReader(pr, 4097))
	var s nativeStatus
	var je error
	if len(raw) > 4096 {
		je = fmt.Errorf("status too large")
	} else {
		s, je = parseNativeStatus(raw)
	}
	if runctx.Err() != nil {
		return RunResult{ExitCode: -1, WallTime: wall, TimedOut: true, Stdout: out.Bytes(), Stderr: errout.Bytes()}
	}
	if je != nil || re != nil || e != nil {
		return RunResult{ExitCode: -1, WallTime: wall, Stderr: append(errout.Bytes(), []byte("\n"+strings.TrimSpace(string(raw)))...), InfrastructureError: true}
	}
	if s.Signal != 0 {
		s.ExitCode = 128 + s.Signal
	}
	return RunResult{ExitCode: s.ExitCode, Signal: fmt.Sprint(s.Signal), WallTime: wall, CPUTime: time.Duration(s.CPUUs) * time.Microsecond, PeakMemoryBytes: s.PeakKb * 1024, TimedOut: s.TimedOut || time.Duration(s.CPUUs)*time.Microsecond > l.WallTime, OutputLimit: s.OutputLimit, OOMKilled: s.OOMKilled, MemoryLimit: l.ReadOnlyWorkspace && nativeAllocationFailure(s.Signal, errout.Bytes()), Stdout: out.Bytes(), Stderr: errout.Bytes()}
}
