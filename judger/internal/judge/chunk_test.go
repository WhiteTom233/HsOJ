package judge

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/WhiteTom233/HsOJ/judger/internal/client"
	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
)

func TestConcurrentChunkMissDownloadsOnceAndPersists(t *testing.T) {
	data := []byte("shared test chunk payload")
	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	var downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		downloads.Add(1)
		w.Header().Set("X-HsOJ-SHA256", digest)
		w.Write(data)
	}))
	defer server.Close()
	c, err := client.New(server.URL, "secret", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	workDir := t.TempDir()
	engine, err := New(Config{WorkDir: workDir, CacheBytes: 1 << 20}, c, nil)
	if err != nil {
		t.Fatal(err)
	}

	const count = 8
	var wg sync.WaitGroup
	errs := make(chan error, count)
	for i := 0; i < count; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			job := &protocol.Job{ID: "job", LeaseToken: string(rune('a' + i))}
			got, err := engine.loadChunk(context.Background(), job, "abc123", int64(len(data)))
			if err == nil && string(got) != string(data) {
				err = fmt.Errorf("got %q", got)
			}
			errs <- err
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := downloads.Load(); got != 1 {
		t.Fatalf("downloads = %d, want 1", got)
	}

	server.Close()
	engine, err = New(Config{WorkDir: workDir, CacheBytes: 1 << 20}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	got, err := engine.loadChunk(context.Background(), &protocol.Job{ID: "job", LeaseToken: "fresh"}, "abc123", int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(data) {
		t.Fatalf("cached data = %q", got)
	}
	if got := downloads.Load(); got != 1 {
		t.Fatalf("cache hit triggered download; downloads = %d", got)
	}
}
