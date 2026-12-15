package sandbox

import (
	"bytes"
	"io"
	"os"
	"sync"
)

const MaxOutputBytes = 1 << 30
const captureMemoryLimit = 256 << 10
const diagnosticPrefixLimit = 128 << 10

type limitedBuffer struct {
	buf         bytes.Buffer
	max         int
	truncated   bool
	onLimit     func()
	diagnostics bool
	err         error
	count       int64
	file        *os.File
	once        sync.Once
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if b.err != nil {
		return n, nil
	}
	remaining := int64(b.max) - b.count
	if remaining < 0 {
		remaining = 0
	}
	keep := int64(n)
	if keep > remaining {
		keep = remaining
	}
	if b.diagnostics {
		prefixLeft := int64(diagnosticPrefixLimit - b.buf.Len())
		if prefixLeft > keep {
			prefixLeft = keep
		}
		if prefixLeft > 0 {
			_, _ = b.buf.Write(p[:prefixLeft])
		}
	} else if keep > 0 {
		if b.file == nil && int64(b.buf.Len())+keep > captureMemoryLimit {
			f, err := os.CreateTemp("", "hsoj-capture-*")
			if err != nil {
				b.fail(err)
				return n, nil
			}
			name := f.Name()
			if err := os.Remove(name); err != nil {
				_ = f.Close()
				b.fail(err)
				return n, nil
			}
			b.file = f
			if _, err := f.Write(b.buf.Bytes()); err != nil {
				b.fail(err)
				return n, nil
			}
			b.buf.Reset()
		}
		if b.file != nil {
			if _, err := b.file.Write(p[:keep]); err != nil {
				b.fail(err)
				return n, nil
			}
		} else if keep > 0 {
			_, _ = b.buf.Write(p[:keep])
		}
	}
	b.count += keep
	if int64(n) > keep {
		b.truncated = true
		b.once.Do(func() {
			if b.onLimit != nil {
				b.onLimit()
			}
		})
	}
	return n, nil
}

func (b *limitedBuffer) fail(err error) {
	b.err = err
	if b.file != nil {
		_ = b.file.Close()
		b.file = nil
	}
	b.once.Do(func() {
		if b.onLimit != nil {
			b.onLimit()
		}
	})
}
func (b *limitedBuffer) Bytes() []byte {
	if b.file != nil {
		return nil
	}
	return b.buf.Bytes()
}
func (b *limitedBuffer) Close() {
	if b.file != nil {
		_ = b.file.Close()
		b.file = nil
	}
}
func (b *limitedBuffer) TakeFile() *os.File {
	if b.file == nil {
		return nil
	}
	f := b.file
	b.file = nil
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		b.err = err
		_ = f.Close()
		return nil
	}
	return f
}

var _ io.Writer = (*limitedBuffer)(nil)
