package sandbox

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestLimitedBufferBoundaries(t *testing.T) {
	b := &limitedBuffer{max: 5}
	calls := 0
	b.onLimit = func() { calls++ }
	_, _ = b.Write([]byte("12"))
	_, _ = b.Write([]byte("345"))
	if b.truncated || calls != 0 || string(b.Bytes()) != "12345" {
		t.Fatalf("exact limit: %q %t %d", b.Bytes(), b.truncated, calls)
	}
	_, _ = b.Write([]byte("6"))
	_, _ = b.Write([]byte("7"))
	if !b.truncated || calls != 1 || string(b.Bytes()) != "12345" {
		t.Fatalf("over limit: %q %t %d", b.Bytes(), b.truncated, calls)
	}
}
func TestLimitedBufferDiagnosticPrefix(t *testing.T) {
	b := &limitedBuffer{max: diagnosticPrefixLimit + 4, diagnostics: true}
	_, _ = b.Write(bytes.Repeat([]byte("x"), diagnosticPrefixLimit+3))
	if len(b.Bytes()) != diagnosticPrefixLimit || b.truncated {
		t.Fatalf("prefix=%d truncated=%v", len(b.Bytes()), b.truncated)
	}
	_, _ = b.Write([]byte("xy"))
	if !b.truncated {
		t.Fatal("write beyond cap did not truncate")
	}
}

func TestLimitedBufferSpillAndTake(t *testing.T) {
	prefix := []byte("non-uniform prefix\x00\xff")
	suffix := bytes.Repeat([]byte("z"), captureMemoryLimit+50-len(prefix))
	want := append(append([]byte(nil), prefix...), suffix...)
	b := &limitedBuffer{max: len(want)}
	_, _ = b.Write(prefix)
	_, _ = b.Write(suffix)
	if b.Bytes() != nil {
		t.Fatal("spilled buffer exposed bytes")
	}
	f := b.TakeFile()
	if f == nil {
		t.Fatal("TakeFile returned nil")
	}
	if _, err := os.Stat(f.Name()); !os.IsNotExist(err) {
		t.Fatalf("spill file still linked: %v", err)
	}
	b.Close()
	got, err := io.ReadAll(f)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("read len=%d err=%v", len(got), err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestLimitedBufferCreateFailure(t *testing.T) {
	t.Setenv("TMPDIR", filepath.Join(t.TempDir(), "missing"))
	b := &limitedBuffer{max: captureMemoryLimit + 1}
	called := 0
	b.onLimit = func() { called++ }
	_, _ = b.Write(bytes.Repeat([]byte("x"), captureMemoryLimit+1))
	if b.err == nil || called != 1 || b.file != nil {
		t.Fatalf("err=%v called=%d file=%v", b.err, called, b.file)
	}
}
