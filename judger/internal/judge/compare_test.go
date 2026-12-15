package judge

import (
	"bytes"
	"testing"
)

func TestSameAnswer(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"answer  \r\nsecond\t\n", "answer\nsecond", true},
		{"\n\ninside\n\n", "\ninside", false},
		{"a\u2028b\u2029", "a\nb", true},
		{"invalid\xffbytes \t\r\n", "invalid\xffbytes\n", true},
		{"a\u00a0", "a", true},
		{"a\u00a0b", "a b", false},
		{"x\r\ny", "x\ny", true},
		{"x\ry", "x\ny", true},
		{"", "\t\r\n", true},
		{"a\n\nb", "a\nb", false},
		{"a", "b", false},
	}
	for _, tc := range cases {
		if got := sameAnswer([]byte(tc.a), []byte(tc.b)); got != tc.want {
			t.Errorf("sameAnswer(%q, %q)=%v want %v", tc.a, tc.b, got, tc.want)
		}
	}
}

func BenchmarkSameAnswer4MiB(b *testing.B) {
	a := bytes.Repeat([]byte("answer payload\n"), (4<<20)/15)
	exact := append([]byte(nil), a...)
	mismatch := append([]byte(nil), a...)
	missingNewline := append([]byte(nil), a[:len(a)-1]...)
	mismatch[len(mismatch)-1] = 'x'
	for _, tc := range []struct {
		name  string
		other []byte
	}{{"exact", exact}, {"different-last-byte", mismatch}, {"missing-newline", missingNewline}} {
		b.Run(tc.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				_ = sameAnswer(a, tc.other)
			}
		})
	}
}
