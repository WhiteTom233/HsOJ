package client

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"testing"
	"time"

	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
)

func TestFinishSerializesCasesAndLease(t *testing.T) {
	for _, verdict := range []string{"CE", "JE", "AC"} {
		t.Run(verdict, func(t *testing.T) {
			var got map[string]any
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("X-HsOJ-Node") != "secret" {
					t.Errorf("missing node token")
				}
				if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
					t.Fatal(err)
				}
				w.WriteHeader(http.StatusOK)
			}))
			defer server.Close()
			c, err := New(server.URL, "secret", time.Second)
			if err != nil {
				t.Fatal(err)
			}
			result := protocol.Result{Verdict: verdict, Score: 0}
			if verdict == "AC" {
				result.Score = 100
				result.Cases = []protocol.CaseResult{{Verdict: "AC", TimeMs: 2}}
			}
			job := &protocol.Job{ID: "job", LeaseToken: "lease"}
			if err := c.Finish(context.Background(), job, result); err != nil {
				t.Fatal(err)
			}
			if got["id"] != "job" || got["leaseToken"] != "lease" {
				t.Fatalf("bad lease payload: %#v", got)
			}
			cases, ok := got["result"].(map[string]any)["cases"].([]any)
			if !ok {
				t.Fatalf("cases must be JSON array: %#v", got)
			}
			if verdict == "AC" && len(cases) != 1 {
				t.Fatalf("expected one AC case, got %#v", cases)
			}
			if verdict != "AC" && len(cases) != 0 {
				t.Fatalf("expected empty cases, got %#v", cases)
			}
		})
	}
}

func TestRedirectIsNotFollowed(t *testing.T) {
	hits := 0
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits++; w.WriteHeader(200) }))
	defer target.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, target.URL, http.StatusFound) }))
	defer redirect.Close()
	c, err := New(redirect.URL, "secret", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	_, err = c.Poll(context.Background())
	if err == nil {
		t.Fatal("expected redirect response to fail")
	}
	if hits != 0 {
		t.Fatal("client followed redirect")
	}
}

func TestNewRequiresSecureOrigin(t *testing.T) {
	for _, base := range []string{"http://example.test", "https://user:pass@example.test", "https://example.test/path"} {
		if _, err := New(base, "token", time.Second); err == nil {
			t.Errorf("accepted unsafe URL %q", base)
		}
	}
	for _, base := range []string{"http://localhost:8080", "http://127.0.0.1:8080", "https://example.test"} {
		if _, err := New(base, "token", time.Second); err != nil {
			t.Errorf("rejected %q: %v", base, err)
		}
	}
}

func TestNodeIDHeaderAndOverride(t *testing.T) {
	t.Setenv("HSOJ_NODE_ID", "worker_node-7")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("X-HsOJ-Node-Id"); got != "worker_node-7" {
			t.Errorf("node ID header = %q", got)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	c, err := New(server.URL, "secret", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Heartbeat(context.Background(), nil); err != nil {
		t.Fatal(err)
	}

	t.Setenv("HSOJ_NODE_ID", "invalid id")
	if _, err := New(server.URL, "secret", time.Second); err == nil {
		t.Fatal("accepted invalid node ID")
	}

	t.Setenv("HSOJ_NODE_ID", "")
	c, err = New(server.URL, "secret", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^[0-9a-f]{32}$`).MatchString(c.nodeID) {
		t.Fatalf("generated node ID is not 128-bit hex: %q", c.nodeID)
	}
}

func TestNewForWorkDirPersistsNodeIDPerDirectory(t *testing.T) {
	t.Setenv("HSOJ_NODE_ID", "")
	base := "http://localhost:8080"
	firstDir := t.TempDir()
	secondDir := t.TempDir()
	first, err := NewForWorkDir(base, "secret", time.Second, firstDir)
	if err != nil {
		t.Fatal(err)
	}
	restarted, err := NewForWorkDir(base, "secret", time.Second, firstDir)
	if err != nil {
		t.Fatal(err)
	}
	if restarted.nodeID != first.nodeID {
		t.Fatalf("reloaded ID %q, want %q", restarted.nodeID, first.nodeID)
	}
	other, err := NewForWorkDir(base, "secret", time.Second, secondDir)
	if err != nil {
		t.Fatal(err)
	}
	if other.nodeID == first.nodeID {
		t.Fatal("separate work directories shared node ID")
	}
}
