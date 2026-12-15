package judge

import (
	"bytes"
	"unicode"
)

// sameAnswer compares output with the judge's whitespace normalization while
// avoiding allocations proportional to the output size.
func sameAnswer(a, b []byte) bool {
	if bytes.Equal(a, b) {
		return true
	}
	a = bytes.TrimRightFunc(a, unicode.IsSpace)
	b = bytes.TrimRightFunc(b, unicode.IsSpace)
	if bytes.Equal(a, b) {
		return true
	}
	if len(a) == 0 || len(b) == 0 || a[len(a)-1] != b[len(b)-1] {
		return false
	}
	for len(a) > 0 && len(b) > 0 {
		ai := bytes.IndexAny(a, "\r\n\u2028\u2029")
		bi := bytes.IndexAny(b, "\r\n\u2028\u2029")
		al, bl := a, b
		if ai >= 0 {
			al = a[:ai]
		}
		if bi >= 0 {
			bl = b[:bi]
		}
		al = bytes.TrimRight(al, " \t")
		bl = bytes.TrimRight(bl, " \t")
		if !bytes.Equal(al, bl) {
			return false
		}
		if ai < 0 || bi < 0 {
			return ai == bi
		}
		an := lineBreakLen(a[ai:])
		bn := lineBreakLen(b[bi:])
		a = a[ai+an:]
		b = b[bi+bn:]
	}
	return len(a) == 0 && len(b) == 0
}

func lineBreakLen(s []byte) int {
	switch s[0] {
	case '\r':
		if len(s) > 1 && s[1] == '\n' {
			return 2
		}
		return 1
	case '\n':
		return 1
	default:
		if len(s) >= 3 {
			return 3
		}
		return len(s)
	}
}
