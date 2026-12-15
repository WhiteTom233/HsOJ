package client

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/WhiteTom233/HsOJ/judger/internal/protocol"
)

const maxChunkBytes = 4 * 1024 * 1024

type StatusError struct{ Code int }

func (e *StatusError) Error() string { return fmt.Sprintf("HsOJ API request failed: HTTP %d", e.Code) }

type Client struct {
	baseURL string
	token   string
	http    *http.Client
}

func New(baseURL, token string, timeout time.Duration) (*Client, error) {
	u, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return nil, fmt.Errorf("HSOJ_BASE_URL must be an absolute HTTP(S) origin")
	}
	host := u.Hostname()
	loopback := host == "localhost" || net.ParseIP(host) != nil && net.ParseIP(host).IsLoopback()
	if u.Scheme != "https" && !(u.Scheme == "http" && loopback) {
		return nil, fmt.Errorf("HSOJ_BASE_URL must use HTTPS except for loopback development")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("HSOJ_BASE_URL must not contain credentials, query, or fragment")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	if u.Path != "" && u.Path != "/" {
		return nil, fmt.Errorf("HSOJ_BASE_URL must be the site origin, without a path")
	}
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("HSOJ_NODE_TOKEN is required")
	}
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	return &Client{
		baseURL: strings.TrimRight(u.String(), "/"),
		token:   token,
		http:    &http.Client{Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}, nil
}

func (c *Client) endpoint(path string) string {
	return c.baseURL + "/api/native/" + strings.TrimLeft(path, "/")
}

func (c *Client) request(ctx context.Context, method, path string, body any, headers map[string]string) (*http.Response, error) {
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.endpoint(path), reader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-HsOJ-Node", c.token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	return c.http.Do(req)
}

func responseError(resp *http.Response) error {
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8192))
	return &StatusError{Code: resp.StatusCode}
}

func (c *Client) Poll(ctx context.Context) (*protocol.Job, error) {
	body := protocol.PollRequest{
		ProtocolVersion: 1,
		Capabilities:    protocol.PollCapabilities(),
	}
	resp, err := c.request(ctx, http.MethodPost, "poll", body, nil)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, responseError(resp)
	}
	defer resp.Body.Close()
	var result protocol.PollResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, fmt.Errorf("decode poll response: %w", err)
	}
	if result.Job != nil && (result.Job.ID == "" || result.Job.LeaseToken == "") {
		return nil, fmt.Errorf("server returned an incomplete job lease")
	}
	return result.Job, nil
}

func (c *Client) Heartbeat(ctx context.Context, job *protocol.Job) error {
	body := map[string]string{}
	if job != nil {
		body["id"] = job.ID
		body["leaseToken"] = job.LeaseToken
	}
	resp, err := c.request(ctx, http.MethodPost, "heartbeat", body, nil)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		return responseError(resp)
	}
	resp.Body.Close()
	return nil
}

func (c *Client) Finish(ctx context.Context, job *protocol.Job, result protocol.Result) error {
	if result.Cases == nil {
		result.Cases = []protocol.CaseResult{}
	}
	body := map[string]any{
		"id": job.ID, "leaseToken": job.LeaseToken, "result": result,
	}
	resp, err := c.request(ctx, http.MethodPost, "finish", body, nil)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		return responseError(resp)
	}
	resp.Body.Close()
	return nil
}

func (c *Client) FetchChunk(ctx context.Context, job *protocol.Job, chunkID string) ([]byte, string, error) {
	headers := map[string]string{
		"X-HsOJ-Job":         job.ID,
		"X-HsOJ-Lease-Token": job.LeaseToken,
	}
	resp, err := c.request(ctx, http.MethodGet, "chunks/"+url.PathEscape(chunkID), nil, headers)
	if err != nil {
		return nil, "", err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, "", responseError(resp)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxChunkBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(data) == 0 || len(data) > maxChunkBytes {
		return nil, "", fmt.Errorf("test-data chunk has an invalid size")
	}
	expected := strings.ToLower(strings.TrimSpace(resp.Header.Get("X-HsOJ-SHA256")))
	sum := sha256.Sum256(data)
	actual := hex.EncodeToString(sum[:])
	if len(expected) != 64 || expected != actual {
		return nil, "", fmt.Errorf("test-data chunk digest mismatch")
	}
	if declared := strings.TrimSpace(resp.Header.Get("Content-Length")); declared != "" {
		n, parseErr := strconv.Atoi(declared)
		if parseErr != nil || n != len(data) {
			return nil, "", fmt.Errorf("test-data chunk length mismatch")
		}
	}
	return data, actual, nil
}
