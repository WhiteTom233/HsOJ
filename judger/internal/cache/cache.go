package cache

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

var ErrObjectTooLarge = errors.New("cache object exceeds configured capacity")

type entry struct {
	size  int64
	atime time.Time
}

type Cache struct {
	root     string
	maxBytes int64
	mu       sync.Mutex
	entries  map[string]entry
	aliases  map[string]string
	used     int64
}

type Stats struct {
	UsedBytes int64
	MaxBytes  int64
	Objects   int
}

func New(root string, maxBytes int64) (*Cache, error) {
	if maxBytes <= 0 {
		return nil, fmt.Errorf("cache capacity must be positive")
	}
	c := &Cache{
		root: root, maxBytes: maxBytes,
		entries: make(map[string]entry), aliases: make(map[string]string),
	}
	for _, dir := range []string{"blobs", "aliases", "tmp"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0700); err != nil {
			return nil, err
		}
	}
	if err := c.scan(); err != nil {
		return nil, err
	}
	c.mu.Lock()
	err := c.evictLocked()
	c.mu.Unlock()
	return c, err
}

func (c *Cache) blobPath(hash string) string {
	return filepath.Join(c.root, "blobs", hash[:2], hash)
}

func validHash(hash string) bool {
	if len(hash) != 64 {
		return false
	}
	_, err := hex.DecodeString(hash)
	return err == nil
}

func validAlias(alias string) bool {
	if len(alias) < 1 || len(alias) > 80 {
		return false
	}
	for _, r := range alias {
		if !(r >= 'a' && r <= 'f' || r >= 'A' && r <= 'F' ||
			r >= '0' && r <= '9' || r == '-') {
			return false
		}
	}
	return true
}

func (c *Cache) scan() error {
	err := filepath.WalkDir(filepath.Join(c.root, "blobs"), func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		hash := d.Name()
		if !validHash(hash) {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		c.entries[hash] = entry{size: info.Size(), atime: info.ModTime()}
		c.used += info.Size()
		return nil
	})
	if err != nil {
		return err
	}
	return filepath.WalkDir(filepath.Join(c.root, "aliases"), func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		alias := d.Name()
		if !validAlias(alias) {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		hash := strings.TrimSpace(string(data))
		if validHash(hash) {
			if _, ok := c.entries[hash]; ok {
				c.aliases[alias] = hash
			}
		}
		return nil
	})
}

func (c *Cache) Put(data []byte) (string, error) {
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	if err := c.PutWithHash(data, hash); err != nil {
		return hash, err
	}
	return hash, nil
}

func (c *Cache) PutWithHash(data []byte, expectedHash string) error {
	if !validHash(expectedHash) {
		return fmt.Errorf("invalid SHA-256 digest")
	}
	sum := sha256.Sum256(data)
	actual := hex.EncodeToString(sum[:])
	if actual != strings.ToLower(expectedHash) {
		return fmt.Errorf("SHA-256 mismatch: expected %s, got %s", expectedHash, actual)
	}
	if int64(len(data)) > c.maxBytes {
		return ErrObjectTooLarge
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if current, ok := c.entries[actual]; ok {
		current.atime = time.Now()
		c.entries[actual] = current
		_ = os.Chtimes(c.blobPath(actual), current.atime, current.atime)
		return nil
	}
	path := c.blobPath(actual)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Join(c.root, "tmp"), "blob-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err = tmp.Write(data); err == nil {
		err = tmp.Sync()
	}
	closeErr := tmp.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		if _, statErr := os.Stat(path); statErr != nil {
			return err
		}
	}
	now := time.Now()
	c.entries[actual] = entry{size: int64(len(data)), atime: now}
	c.used += int64(len(data))
	if err := c.evictLocked(); err != nil {
		return err
	}
	return nil
}

func (c *Cache) Get(hash string) ([]byte, bool, error) {
	if !validHash(hash) {
		return nil, false, nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	item, ok := c.entries[hash]
	if !ok {
		return nil, false, nil
	}
	data, err := os.ReadFile(c.blobPath(hash))
	if err != nil {
		if os.IsNotExist(err) {
			delete(c.entries, hash)
			c.used -= item.size
			return nil, false, nil
		}
		return nil, false, err
	}
	sum := sha256.Sum256(data)
	if hex.EncodeToString(sum[:]) != hash {
		_ = os.Remove(c.blobPath(hash))
		delete(c.entries, hash)
		c.used -= item.size
		return nil, false, nil
	}
	now := time.Now()
	item.atime = now
	c.entries[hash] = item
	_ = os.Chtimes(c.blobPath(hash), now, now)
	return data, true, nil
}

func (c *Cache) SetAlias(alias, hash string) error {
	if !validAlias(alias) || !validHash(hash) {
		return fmt.Errorf("invalid cache alias or digest")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.entries[hash]; !ok {
		return fmt.Errorf("cache object does not exist")
	}
	path := filepath.Join(c.root, "aliases", alias)
	tmp, err := os.CreateTemp(filepath.Join(c.root, "tmp"), "alias-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if _, err := io.WriteString(tmp, hash+"\n"); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(name, path); err != nil {
		return err
	}
	c.aliases[alias] = hash
	return nil
}

func (c *Cache) GetAlias(alias string) ([]byte, string, bool, error) {
	if !validAlias(alias) {
		return nil, "", false, nil
	}
	c.mu.Lock()
	hash, ok := c.aliases[alias]
	c.mu.Unlock()
	if !ok {
		return nil, "", false, nil
	}
	data, found, err := c.Get(hash)
	if err != nil || !found {
		return nil, "", false, err
	}
	return data, hash, true, nil
}

func (c *Cache) Stats() Stats {
	c.mu.Lock()
	defer c.mu.Unlock()
	return Stats{UsedBytes: c.used, MaxBytes: c.maxBytes, Objects: len(c.entries)}
}

func (c *Cache) evictLocked() error {
	if c.used <= c.maxBytes {
		return nil
	}
	type candidate struct {
		hash string
		item entry
	}
	items := make([]candidate, 0, len(c.entries))
	for hash, item := range c.entries {
		items = append(items, candidate{hash: hash, item: item})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].item.atime.Before(items[j].item.atime) })
	for _, item := range items {
		if c.used <= c.maxBytes {
			break
		}
		if err := os.Remove(c.blobPath(item.hash)); err != nil && !os.IsNotExist(err) {
			return err
		}
		delete(c.entries, item.hash)
		c.used -= item.item.size
		for alias, hash := range c.aliases {
			if hash == item.hash {
				delete(c.aliases, alias)
				_ = os.Remove(filepath.Join(c.root, "aliases", alias))
			}
		}
	}
	return nil
}
