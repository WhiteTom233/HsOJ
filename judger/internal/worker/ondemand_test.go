package worker

import (
	"context"
	"github.com/WhiteTom233/HsOJ/judger/internal/client"
	"net/http"
	"net/http/httptest"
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
