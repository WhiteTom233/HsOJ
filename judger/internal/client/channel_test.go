package client

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"testing"

	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
)

func TestChannelPollHeartbeatAndFetchChunk(t *testing.T) {
	guest, host := net.Pipe()
	defer guest.Close()
	defer host.Close()
	client := NewChannel(guest)
	client.SetMachine(protocol.Machine{Workers: 3, CPUCores: 7, CPUModel: "test CPU", MemoryMiB: 4096})
	chunk := []byte("test case payload")
	digest := sha256.Sum256(chunk)
	requests := make(chan channelRequest, 3)
	serverErr := make(chan error, 1)
	go func() {
		defer host.Close()
		r := bufio.NewReader(host)
		responses := []channelResponse{
			{Status: http.StatusOK, Body: []byte(`{"job":null}`)},
			{Status: http.StatusOK},
			{Status: http.StatusOK, SHA256: hex.EncodeToString(digest[:]), Body: chunk},
		}
		for _, response := range responses {
			line, err := r.ReadBytes('\n')
			if err != nil {
				serverErr <- err
				return
			}
			var request channelRequest
			if err := json.Unmarshal(line, &request); err != nil {
				serverErr <- err
				return
			}
			requests <- request
			encoded, err := json.Marshal(response)
			if err != nil {
				serverErr <- err
				return
			}
			if _, err := host.Write(append(encoded, '\n')); err != nil {
				serverErr <- err
				return
			}
		}
		serverErr <- nil
	}()

	if job, err := client.Poll(context.Background()); err != nil || job != nil {
		t.Fatalf("Poll() = (%v, %v), want (nil, nil)", job, err)
	}
	job := &protocol.Job{ID: "job-123", LeaseToken: "lease-secret"}
	if err := client.Heartbeat(context.Background(), job); err != nil {
		t.Fatalf("Heartbeat(): %v", err)
	}
	got, gotDigest, err := client.FetchChunk(context.Background(), job, "chunk_123")
	if err != nil {
		t.Fatalf("FetchChunk(): %v", err)
	}
	if string(got) != string(chunk) || gotDigest != hex.EncodeToString(digest[:]) {
		t.Fatalf("FetchChunk() = (%q, %q), want (%q, %x)", got, gotDigest, chunk, digest)
	}
	if err := <-serverErr; err != nil {
		t.Fatalf("channel peer: %v", err)
	}
	close(requests)
	gotRequests := make([]channelRequest, 0, 3)
	for request := range requests {
		gotRequests = append(gotRequests, request)
	}
	if len(gotRequests) != 3 {
		t.Fatalf("received %d requests, want 3", len(gotRequests))
	}
	if gotRequests[0].Path != "/api/native/poll" || len(gotRequests[0].Body) == 0 {
		t.Errorf("poll frame = %+v", gotRequests[0])
	}
	var pollBody struct {
		Machine protocol.Machine `json:"machine"`
	}
	if err := json.Unmarshal(gotRequests[0].Body, &pollBody); err != nil || pollBody.Machine.Workers != 3 || pollBody.Machine.CPUCores != 7 || pollBody.Machine.CPUModel != "test CPU" || pollBody.Machine.MemoryMiB != 4096 {
		t.Errorf("poll machine = %+v, err=%v", pollBody.Machine, err)
	}
	if gotRequests[1].Path != "/api/native/heartbeat" || gotRequests[1].Job != "" || gotRequests[1].Lease != "" || len(gotRequests[1].Body) == 0 {
		t.Errorf("heartbeat frame = %+v", gotRequests[1])
	}
	var heartbeatBody struct {
		Machine protocol.Machine `json:"machine"`
	}
	if err := json.Unmarshal(gotRequests[1].Body, &heartbeatBody); err != nil || heartbeatBody.Machine.Workers != 3 || heartbeatBody.Machine.CPUCores != 7 || heartbeatBody.Machine.CPUModel != "test CPU" || heartbeatBody.Machine.MemoryMiB != 4096 {
		t.Errorf("heartbeat machine = %+v, err=%v", heartbeatBody.Machine, err)
	}
	if gotRequests[2].Path != "/api/native/chunks/chunk_123" || gotRequests[2].Job != job.ID || gotRequests[2].Lease != job.LeaseToken || len(gotRequests[2].Body) != 0 {
		t.Errorf("chunk frame = %+v", gotRequests[2])
	}
}

func TestChannelRejectsUnsupportedRouteAndBoundsFrames(t *testing.T) {
	guest, host := net.Pipe()
	defer guest.Close()
	defer host.Close()
	c := NewChannel(guest)
	req, err := http.NewRequest(http.MethodGet, "http://127.0.0.1/api/native/anything", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.http.Do(req); err == nil {
		t.Fatal("unsupported route accepted")
	}
	if _, err := readBoundedLine(bufio.NewReader(strings.NewReader("12345\n")), 4); err == nil {
		t.Fatal("oversized frame accepted")
	}
}
