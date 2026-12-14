package cache

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

func TestCachePersistsAndUsesAliases(t *testing.T) {
	root := t.TempDir()
	c, err := New(root, 32)
	if err != nil {
		t.Fatal(err)
	}
	data := []byte("testdata chunk")
	hash := sha256.Sum256(data)
	digest := hex.EncodeToString(hash[:])
	if err := c.PutWithHash(data, digest); err != nil {
		t.Fatal(err)
	}
	if err := c.SetAlias("123e4567-e89b-42d3-a456-426614174000", digest); err != nil {
		t.Fatal(err)
	}
	got, gotHash, ok, err := c.GetAlias("123e4567-e89b-42d3-a456-426614174000")
	if err != nil || !ok {
		t.Fatalf("cache lookup failed: found=%v err=%v", ok, err)
	}
	if string(got) != string(data) || gotHash != digest {
		t.Fatalf("unexpected cache result")
	}

	reopened, err := New(root, 32)
	if err != nil {
		t.Fatal(err)
	}
	got, _, ok, err = reopened.GetAlias("123e4567-e89b-42d3-a456-426614174000")
	if err != nil || !ok || string(got) != string(data) {
		t.Fatalf("cache did not survive restart: found=%v err=%v", ok, err)
	}
}

func TestCacheEvictsLeastRecentlyUsed(t *testing.T) {
	root := t.TempDir()
	c, err := New(root, 10)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := c.Put([]byte("aaaa"))
	b, _ := c.Put([]byte("bbbb"))
	if _, ok, err := c.Get(a); err != nil || !ok {
		t.Fatalf("expected first object to be present")
	}
	if _, err := c.Put([]byte("cccccc")); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := c.Get(a); !ok {
		t.Fatal("recently used object was evicted")
	}
	if _, ok, _ := c.Get(b); ok {
		t.Fatal("least recently used object was not evicted")
	}
}

func TestCacheRejectsWrongDigest(t *testing.T) {
	c, err := New(t.TempDir(), 16)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.PutWithHash([]byte("hello"), "0000000000000000000000000000000000000000000000000000000000000000"); err == nil {
		t.Fatal("expected digest mismatch")
	}
}

func TestCacheCreatesContentAddressedPath(t *testing.T) {
	c, err := New(t.TempDir(), 16)
	if err != nil {
		t.Fatal(err)
	}
	hash, err := c.Put([]byte("abc"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(c.root, "blobs", hash[:2], hash)); err != nil {
		t.Fatal(err)
	}
}
