package worker

import (
	"context"
	"errors"
	"github.com/WhiteTom233/HsOJ/judger/internal/client"
	"github.com/WhiteTom233/HsOJ/judger/internal/judge"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestProcessOneEmptyPoll(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"job":null}`))
	}))
	defer srv.Close()
	c, err := client.New(srv.URL, "token", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	got, err := (&Worker{Client: c}).ProcessOne(context.Background())
	if err != nil || got || calls != 1 {
		t.Fatalf("got=%v calls=%d err=%v", got, calls, err)
	}
}
func TestProcessOneUnauthorizedPoll(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusUnauthorized)
		w.Write([]byte("secret"))
	}))
	defer srv.Close()
	c, err := client.New(srv.URL, "token", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	got, err := (&Worker{Client: c}).ProcessOne(context.Background())
	if err == nil || got || calls != 1 {
		t.Fatalf("got=%v calls=%d err=%v", got, calls, err)
	}
	if err.Error() == "secret" {
		t.Fatal("server body leaked")
	}
}

func TestDrainRunsConcurrentWorkers(t *testing.T) {
	const n = 8
	barrier := make(chan struct{})
	var mu sync.Mutex
	seen := make(map[int]int)
	ready := make(chan struct{}, n)
	go func() {
		for i := 0; i < n; i++ {
			<-ready
		}
		close(barrier)
	}()
	count, err := Drain(context.Background(), n, 0, time.Millisecond, func(_ context.Context, id int) (bool, error) {
		mu.Lock()
		seen[id]++
		attempt := seen[id]
		mu.Unlock()
		if attempt == 1 {
			ready <- struct{}{}
			<-barrier
			return true, nil
		}
		return false, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if count != n {
		t.Fatalf("completed = %d, want %d", count, n)
	}
}

func TestDrainRefillAfterEmpty(t *testing.T) {
	var mu sync.Mutex
	calls, jobs := 0, 0
	count, err := Drain(context.Background(), 1, 35*time.Millisecond, 4*time.Millisecond, func(context.Context, int) (bool, error) {
		mu.Lock()
		defer mu.Unlock()
		calls++
		if calls == 1 {
			return false, nil
		}
		if jobs == 0 {
			jobs++
			return true, nil
		}
		return false, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if count != 1 || jobs != 1 {
		t.Fatalf("count=%d jobs=%d", count, jobs)
	}
}

func TestDrainErrorWaitsForActive(t *testing.T) {
	entered := make(chan struct{})
	release := make(chan struct{})
	boom := errors.New("poll failed")
	count, err := Drain(context.Background(), 2, time.Second, time.Millisecond, func(_ context.Context, id int) (bool, error) {
		if id == 1 {
			<-entered
			close(release)
			return false, boom
		}
		select {
		case <-entered:
			return false, nil
		default:
			close(entered)
		}
		<-release
		return true, nil
	})
	if !errors.Is(err, boom) || count != 1 {
		t.Fatalf("count=%d err=%v", count, err)
	}
}

func TestProcessOneSupersededFinish(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/native/poll":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"job":{"protocolVersion":1,"id":"stale","leaseToken":"lease","attempt":1,"leaseUntil":9999999999999,"profile":{"compiler":"g++","standard":"c++17","optimization":"-O0"},"source":"int main(){}","limits":{"timeMs":1000,"memoryMb":64},"fileIO":{"input":"../bad","output":"plus.out"},"testdata":{"files":[],"groups":[{"id":"g","name":"g","score":100,"mode":"sum","cases":[]}]}}}`))
		case "/api/native/finish":
			calls++
			w.WriteHeader(http.StatusConflict)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	c, err := client.New(srv.URL, "token", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	got, err := (&Worker{Client: c, Engine: &judge.Engine{}}).ProcessOne(context.Background())
	if err != nil || got || calls != 1 {
		t.Fatalf("got=%v finishCalls=%d err=%v", got, calls, err)
	}
}
