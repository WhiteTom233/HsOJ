package judge

import "testing"

func TestOutputComparisonIgnoresTrailingWhitespace(t *testing.T) {
	if !equalOutput("answer  \r\nsecond\t\n", "answer\nsecond") {
		t.Fatal("trailing whitespace should be ignored")
	}
	if equalOutput("wrong\n", "right\n") {
		t.Fatal("different output should not compare equal")
	}
}

func TestFirstPositive(t *testing.T) {
	if firstPositive(120, 300) != 120 || firstPositive(0, 300) != 300 {
		t.Fatal("unexpected limit fallback")
	}
}
