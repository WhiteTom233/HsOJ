package sandbox

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEnsureManagerLeafMovesSelfOnlyAtCurrentDelegatedRoot(t *testing.T) {
	root := t.TempDir()
	leaf := filepath.Join(root, "hsoj-manager")
	if err := os.Mkdir(leaf, 0700); err != nil {
		t.Fatal(err)
	}
	procs := filepath.Join(leaf, "cgroup.procs")
	if err := os.WriteFile(procs, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := ensureManagerLeaf(root, root, 1234); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(procs)
	if strings.TrimSpace(string(b)) != "1234" {
		t.Fatalf("pid not moved: %q", b)
	}
	if err := ensureManagerLeaf(filepath.Join(root, "external"), root, 5678); err != nil {
		t.Fatal(err)
	}
	b, _ = os.ReadFile(procs)
	if strings.TrimSpace(string(b)) != "1234" {
		t.Fatalf("external root moved process: %q", b)
	}
}

func TestEnsureManagerLeafFailsClosed(t *testing.T) {
	root := t.TempDir()
	if err := ensureManagerLeaf(root, root, 1234); err == nil {
		t.Fatal("expected missing cgroup.procs error")
	}
}

func TestEnsureManagerLeafIsIdempotentInDedicatedLeaf(t *testing.T) {
	root := t.TempDir()
	leaf := filepath.Join(root, "hsoj-manager")
	if err := os.Mkdir(leaf, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(leaf, "cgroup.procs"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := ensureManagerLeaf(root, leaf, 99); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(leaf, "cgroup.procs"))
	if len(b) != 0 {
		t.Fatalf("already dedicated process moved: %q", b)
	}
}
