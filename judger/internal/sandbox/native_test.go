package sandbox

import (
	"syscall"
	"testing"
)

func TestParseNativeStatus(t *testing.T) {
	if _, err := parseNativeStatus([]byte(`{}`)); err == nil {
		t.Fatal("empty status accepted")
	}
	status, err := parseNativeStatus([]byte(`{"exitCode":0,"signal":0,"cpuUs":12,"peakKb":4,"timedOut":false,"outputLimit":false,"oomKilled":false}`))
	if err != nil {
		t.Fatal(err)
	}
	if status.ExitCode != 0 || status.CPUUs != 12 {
		t.Fatalf("unexpected status: %#v", status)
	}
}

func TestNativeAllocationFailureHint(t *testing.T) {
	diagnostic := []byte("terminate called after throwing an instance of 'std::bad_alloc'")
	if !nativeAllocationFailure(int(syscall.SIGABRT), diagnostic) {
		t.Fatal("expected bad_alloc hint")
	}
	if nativeAllocationFailure(0, diagnostic) {
		t.Fatal("normal exit classified as memory failure")
	}
	if nativeAllocationFailure(int(syscall.SIGSEGV), []byte("Segmentation fault")) {
		t.Fatal("plain segfault classified as memory failure")
	}
}
