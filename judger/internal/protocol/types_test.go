package protocol

import "testing"

func TestSupportedProfiles(t *testing.T) {
	profiles := SupportedProfiles()
	if len(profiles) != 10 {
		t.Fatalf("expected ten C++ profiles, got %d", len(profiles))
	}
	for _, profile := range profiles {
		if profile.Compiler != "g++" {
			t.Fatalf("unexpected compiler: %s", profile.Compiler)
		}
	}
}
