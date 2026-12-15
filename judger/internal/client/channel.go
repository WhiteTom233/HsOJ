package client

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
)

const (
	channelRequestLimit  = 1 << 20
	channelResponseLimit = 16 << 20
	channelFrameLimit    = 23 << 20
)

var chunkIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

type channelRequest struct {
	Path  string `json:"path"`
	Job   string `json:"job,omitempty"`
	Lease string `json:"lease,omitempty"`
	Body  []byte `json:"body,omitempty"`
}

type channelResponse struct {
	Status int    `json:"status"`
	SHA256 string `json:"sha256,omitempty"`
	Body   []byte `json:"body,omitempty"`
}

type channelTransport struct {
	rw     io.ReadWriteCloser
	reader *bufio.Reader
	mu     sync.Mutex
}

// NewChannel creates an API client whose only transport is a serialized,
// newline-delimited JSON stream. It never opens a network connection.
func NewChannel(rw io.ReadWriteCloser) *Client {
	t := &channelTransport{rw: rw, reader: bufio.NewReader(rw)}
	return &Client{
		baseURL: "http://127.0.0.1",
		http: &http.Client{
			Transport: t,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func (t *channelTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL == nil || req.URL.Scheme != "http" || req.URL.Host != "127.0.0.1" || req.Host != "" && req.Host != "127.0.0.1" {
		return nil, fmt.Errorf("channel transport rejects non-local URL")
	}
	path, err := allowedChannelPath(req.Method, req.URL)
	if err != nil {
		return nil, err
	}
	var body []byte
	if req.Body != nil {
		body, err = io.ReadAll(io.LimitReader(req.Body, channelRequestLimit+1))
		_ = req.Body.Close()
		if err != nil {
			return nil, err
		}
		if len(body) > channelRequestLimit {
			return nil, fmt.Errorf("channel request exceeds size limit")
		}
	}
	frame := channelRequest{Path: path, Body: body}
	if strings.HasPrefix(path, "/api/native/chunks/") {
		frame.Job = req.Header.Get("X-HsOJ-Job")
		frame.Lease = req.Header.Get("X-HsOJ-Lease-Token")
	}
	encoded, err := json.Marshal(frame)
	if err != nil {
		return nil, err
	}
	if len(encoded)+1 > channelFrameLimit {
		return nil, fmt.Errorf("channel request frame exceeds size limit")
	}
	select {
	case <-req.Context().Done():
		return nil, req.Context().Err()
	default:
	}

	t.mu.Lock()
	defer t.mu.Unlock()
	// Once a frame starts, finish the exchange even if the caller cancels so
	// the next request cannot consume this response and lose framing sync.
	if err := writeFull(t.rw, append(encoded, '\n')); err != nil {
		return nil, fmt.Errorf("write channel request: %w", err)
	}
	line, err := readBoundedLine(t.reader, channelFrameLimit)
	if err != nil {
		return nil, fmt.Errorf("read channel response: %w", err)
	}
	var response channelResponse
	if err := json.Unmarshal(line, &response); err != nil {
		return nil, fmt.Errorf("decode channel response: %w", err)
	}
	if response.Status < 100 || response.Status > 599 || len(response.Body) > channelResponseLimit {
		return nil, fmt.Errorf("invalid channel response")
	}
	if err := req.Context().Err(); err != nil {
		return nil, err
	}
	return &http.Response{
		StatusCode:    response.Status,
		Status:        fmt.Sprintf("%d %s", response.Status, http.StatusText(response.Status)),
		Header:        http.Header{"X-Hsoj-Sha256": []string{response.SHA256}},
		Body:          io.NopCloser(bytes.NewReader(response.Body)),
		ContentLength: int64(len(response.Body)),
		Request:       req,
	}, nil
}

func writeFull(w io.Writer, data []byte) error {
	for len(data) > 0 {
		n, err := w.Write(data)
		if n > 0 {
			data = data[n:]
		}
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
	}
	return nil
}

func allowedChannelPath(method string, u *url.URL) (string, error) {
	path := u.EscapedPath()
	if u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("channel transport rejects query and fragment")
	}
	switch {
	case method == http.MethodPost && path == "/api/native/poll":
		return path, nil
	case method == http.MethodPost && path == "/api/native/heartbeat":
		return path, nil
	case method == http.MethodPost && path == "/api/native/finish":
		return path, nil
	case method == http.MethodGet && strings.HasPrefix(path, "/api/native/chunks/"):
		rawID := strings.TrimPrefix(path, "/api/native/chunks/")
		id, err := url.PathUnescape(rawID)
		if err == nil && chunkIDPattern.MatchString(id) && !strings.Contains(rawID, "/") {
			return "/api/native/chunks/" + id, nil
		}
	}
	return "", fmt.Errorf("channel transport rejects method or path")
}

func readBoundedLine(r *bufio.Reader, limit int) ([]byte, error) {
	var line []byte
	for {
		part, err := r.ReadSlice('\n')
		if len(line)+len(part) > limit+1 {
			return nil, fmt.Errorf("channel frame exceeds size limit")
		}
		line = append(line, part...)
		if err == nil {
			return bytes.TrimSuffix(line, []byte{'\n'}), nil
		}
		if err != bufio.ErrBufferFull {
			return nil, err
		}
	}
}
