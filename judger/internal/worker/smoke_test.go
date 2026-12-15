package worker

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const smokeChunkID = "123e4567-e89b-42d3-a456-426614174000"

type smokeFinish struct {
	id      string
	verdict string
	message string
	cases   []struct {
		Verdict string `json:"verdict"`
	}
}

func TestNativeSmoke(t *testing.T) {
	binary := os.Getenv("HSOJ_SMOKE_BINARY")
	if binary == "" {
		t.Skip("set HSOJ_SMOKE_BINARY to a built hsoj-judger binary")
	}
	if _, err := os.Stat(binary); err != nil {
		t.Fatalf("smoke binary %q: %v", binary, err)
	}
	if _, err := exec.LookPath("g++"); err != nil {
		t.Fatalf("g++ required: %v", err)
	}
	const nodeToken, lease = "smoke-node-token", "smoke-lease-token"
	chunk := []byte("2 3\n")
	digest := sha256.Sum256(chunk)
	var mu sync.Mutex
	next, fetches := 0, 0
	finishes := make(chan smokeFinish, 4)
	jobs := []map[string]any{
		smokeJob("smoke-ac", `#include <cstdio>
int main(){int a,b;if(scanf("%d%d",&a,&b)!=2)return 1;printf("%d\n",a+b);}`, true),
		smokeJob("smoke-wa", `#include <cstdio>
int main(){puts("0");}`, true),
		smokeJob("smoke-ce", `int main( {`, false),
		func() map[string]any {
			job := smokeJob("smoke-file", `#include <cstdio>
int main(){if(!freopen("plus.in","r",stdin)||!freopen("plus.out","w",stdout))return 2;int a,b;if(scanf("%d%d",&a,&b)!=2)return 1;printf("%d\n",a+b);}`, true)
			job["fileIO"] = map[string]string{"input": "plus.in", "output": "plus.out"}
			return job
		}(),
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-HsOJ-Node") != nodeToken {
			http.Error(w, "node auth", http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/native/poll":
			var poll struct {
				Capabilities struct {
					Features []string `json:"features"`
				} `json:"capabilities"`
			}
			_ = json.NewDecoder(r.Body).Decode(&poll)
			found := false
			for _, feature := range poll.Capabilities.Features {
				if feature == "file-io-v1" {
					found = true
				}
			}
			if !found {
				http.Error(w, "missing file-io-v1 capability", http.StatusBadRequest)
				return
			}
			mu.Lock()
			defer mu.Unlock()
			if next == len(jobs) {
				_ = json.NewEncoder(w).Encode(map[string]any{"job": nil})
				return
			}
			job := jobs[next]
			next++
			_ = json.NewEncoder(w).Encode(map[string]any{"job": job})
		case r.Method == http.MethodGet && r.URL.Path == "/api/native/chunks/"+smokeChunkID:
			if r.Header.Get("X-HsOJ-Job") == "" || r.Header.Get("X-HsOJ-Lease-Token") != lease {
				http.Error(w, "lease", http.StatusUnauthorized)
				return
			}
			mu.Lock()
			fetches++
			mu.Unlock()
			w.Header().Set("X-HsOJ-SHA256", hex.EncodeToString(digest[:]))
			_, _ = w.Write(chunk)
		case r.Method == http.MethodPost && r.URL.Path == "/api/native/heartbeat":
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodPost && r.URL.Path == "/api/native/finish":
			var body struct {
				ID     string `json:"id"`
				Lease  string `json:"leaseToken"`
				Result struct {
					Verdict string `json:"verdict"`
					Message string `json:"message"`
					Cases   []struct {
						Verdict string `json:"verdict"`
					} `json:"cases"`
				} `json:"result"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			if body.Lease != lease {
				http.Error(w, "lease", http.StatusUnauthorized)
				return
			}
			finishes <- smokeFinish{id: body.ID, verdict: body.Result.Verdict, message: body.Result.Message, cases: body.Result.Cases}
			w.WriteHeader(http.StatusOK)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	temp := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary)
	cmd.Env = append(os.Environ(), "HSOJ_BASE_URL="+server.URL, "HSOJ_NODE_TOKEN="+nodeToken,
		"HSOJ_WORK_DIR="+filepath.Join(temp, "work"), "HSOJ_WORKERS=1", "HSOJ_POLL_INTERVAL_MS=25",
		"HSOJ_CACHE_GIB=1", "HSOJ_BWRAP="+smokeBwrap())
	if root := os.Getenv("HSOJ_CGROUP_ROOT"); root != "" {
		cmd.Env = append(cmd.Env, "HSOJ_CGROUP_ROOT="+root)
	}
	var logs strings.Builder
	cmd.Stdout, cmd.Stderr = &logs, &logs
	if err := cmd.Start(); err != nil {
		t.Fatalf("start judger: %v", err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	want := map[string]string{"smoke-ac": "AC", "smoke-wa": "WA", "smoke-ce": "CE", "smoke-file": "AC"}
	seen := make(map[string]bool)
	for len(seen) < len(want) {
		select {
		case result := <-finishes:
			expected, ok := want[result.id]
			if !ok {
				_ = cmd.Process.Kill()
				t.Fatalf("unexpected finish %q: %s", result.id, logs.String())
			}
			if seen[result.id] {
				_ = cmd.Process.Kill()
				t.Fatalf("duplicate finish %q", result.id)
			}
			if result.verdict != expected {
				_ = cmd.Process.Kill()
				t.Fatalf("%s verdict %s, want %s; message: %s\n%s", result.id, result.verdict, expected, result.message, logs.String())
			}
			if result.id == "smoke-ce" && (result.cases == nil || len(result.cases) != 0) {
				_ = cmd.Process.Kill()
				t.Fatalf("CE cases must be non-null empty; got %#v", result.cases)
			}
			seen[result.id] = true
		case err := <-done:
			t.Fatalf("judger exited before smoke completed: %v\n%s", err, logs.String())
		case <-ctx.Done():
			_ = cmd.Process.Kill()
			<-done
			t.Fatalf("smoke timed out\n%s", logs.String())
		}
	}
	mu.Lock()
	gotFetches := fetches
	mu.Unlock()
	if gotFetches != 1 {
		_ = cmd.Process.Kill()
		t.Fatalf("common chunk fetched %d times, want exactly once", gotFetches)
	}
	_ = cmd.Process.Signal(os.Interrupt)
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("judger shutdown: %v\n%s", err, logs.String())
		}
	case <-ctx.Done():
		_ = cmd.Process.Kill()
		t.Fatalf("judger did not stop\n%s", logs.String())
	}
}

func smokeJob(id, source string, useChunk bool) map[string]any {
	input := map[string]any{"path": "shared.in", "content": "2 3\n"}
	if useChunk {
		input = map[string]any{"path": "shared.in", "chunks": []any{map[string]any{"id": smokeChunkID, "bytes": 4}}}
	}
	files := []any{input, map[string]any{"path": "answer.out", "content": "5\n"}}
	return map[string]any{
		"protocolVersion": 1, "id": id, "leaseToken": "smoke-lease-token", "attempt": 1,
		"leaseUntil": time.Now().Add(5 * time.Minute).UnixMilli(),
		"profile":    map[string]string{"compiler": "g++", "standard": "c++17", "optimization": "-O0"},
		"source":     source, "limits": map[string]int{"timeMs": 3000, "memoryMb": 128},
		"testdata": map[string]any{"files": files, "groups": []any{map[string]any{
			"id": "g", "name": "g", "score": 100, "mode": "sum",
			"cases": []any{map[string]string{"input": "shared.in", "output": "answer.out"}},
		}}},
	}
}

func smokeBwrap() string {
	if path, err := exec.LookPath("bwrap"); err == nil {
		return path
	}
	return "bwrap"
}
