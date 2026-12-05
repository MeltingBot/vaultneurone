package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"testing"

	"golang.org/x/crypto/pbkdf2"
	"crypto/sha256"
)

// ─── Envelope builders (simulate JS side) ───────────────────

func buildVNEnvelope(plaintext, key []byte) ([]byte, error) {
	iv := make([]byte, ivLen)
	rand.Read(iv)
	block, _ := aes.NewCipher(key)
	gcm, _ := cipher.NewGCM(block)
	ct := gcm.Seal(nil, iv, plaintext, nil)

	env := make([]byte, vnHeaderSize+len(ct))
	env[0], env[1], env[2], env[3] = vnMagic0, vnMagic1, vnVersion, 0x00
	copy(env[4:16], iv)
	copy(env[16:], ct)
	return env, nil
}

func buildOPFSEnvelope(plaintext, key []byte) ([]byte, error) {
	iv := make([]byte, ivLen)
	rand.Read(iv)
	block, _ := aes.NewCipher(key)
	gcm, _ := cipher.NewGCM(block)
	ct := gcm.Seal(nil, iv, plaintext, nil)

	env := make([]byte, opfsHeaderSize+len(ct))
	env[0], env[1] = opfsMagic0, opfsMagic1
	copy(env[2:14], iv)
	copy(env[14:], ct)
	return env, nil
}

func b64(data []byte) string {
	return base64.StdEncoding.EncodeToString(data)
}

func randKey() []byte {
	k := make([]byte, keyLen)
	rand.Read(k)
	return k
}

// ─── VN format ──────────────────────────────────────────────

func TestVNRoundtrip(t *testing.T) {
	key := randKey()
	original := []byte(`{"version":"1.0.0"}`)
	env, _ := buildVNEnvelope(original, key)
	dec, err := decryptChunk(env, key)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(original, dec) {
		t.Fatal("mismatch")
	}
}

// ─── OPFS format ────────────────────────────────────────────

func TestOPFSRoundtrip(t *testing.T) {
	key := randKey()
	original := []byte("opfs chunk data")
	env, _ := buildOPFSEnvelope(original, key)
	dec, err := decryptChunk(env, key)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(original, dec) {
		t.Fatal("mismatch")
	}
}

// ─── Auto-detect ────────────────────────────────────────────

func TestAutoDetect(t *testing.T) {
	key := randKey()

	vnEnv, _ := buildVNEnvelope([]byte("vn"), key)
	opfsEnv, _ := buildOPFSEnvelope([]byte("opfs"), key)

	r1, _ := decryptChunk(vnEnv, key)
	r2, _ := decryptChunk(opfsEnv, key)

	if string(r1) != "vn" || string(r2) != "opfs" {
		t.Fatal("auto-detect failed")
	}
}

// ─── Wrong key ──────────────────────────────────────────────

func TestWrongKey(t *testing.T) {
	right, wrong := randKey(), randKey()

	vnEnv, _ := buildVNEnvelope([]byte("s"), right)
	if _, err := decryptChunk(vnEnv, wrong); err == nil {
		t.Fatal("expected error (VN)")
	}

	opfsEnv, _ := buildOPFSEnvelope([]byte("s"), right)
	if _, err := decryptChunk(opfsEnv, wrong); err == nil {
		t.Fatal("expected error (OPFS)")
	}
}

// ─── Bad envelope ───────────────────────────────────────────

func TestBadMagic(t *testing.T) {
	if _, err := decryptChunk([]byte{0xAA, 0xBB, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}, randKey()); err == nil {
		t.Fatal("expected error")
	}
}

func TestTooShort(t *testing.T) {
	if _, err := decryptChunk([]byte{0x56}, randKey()); err == nil {
		t.Fatal("expected error")
	}
}

// ─── DEK recovery ───────────────────────────────────────────

func simulateZNEncryptDEK(password string, salt, dek []byte, version int) *DEKRecovery {
	iter := pbkdf2Iterations[version]
	kek := pbkdf2.Key([]byte(password), salt, iter, keyLen, sha256.New)
	dekIV := make([]byte, ivLen)
	rand.Read(dekIV)
	block, _ := aes.NewCipher(kek)
	gcm, _ := cipher.NewGCM(block)
	encDEK := gcm.Seal(nil, dekIV, dek, nil)

	return &DEKRecovery{
		Salt:         b64(salt),
		EncryptedDEK: b64(encDEK),
		DEKIV:        b64(dekIV),
		Version:      version,
	}
}

func TestRecoverDEK(t *testing.T) {
	salt := make([]byte, 16)
	rand.Read(salt)
	dek := randKey()

	recovery := simulateZNEncryptDEK("master", salt, dek, 2)
	recovered, err := recoverDEK("master", recovery)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(dek, recovered) {
		t.Fatal("DEK mismatch")
	}
}

func TestRecoverDEKWrongPassword(t *testing.T) {
	salt := make([]byte, 16)
	rand.Read(salt)
	recovery := simulateZNEncryptDEK("right", salt, randKey(), 2)
	if _, err := recoverDEK("wrong", recovery); err == nil {
		t.Fatal("expected error")
	}
}

func TestRecoverDEKV1(t *testing.T) {
	salt := make([]byte, 16)
	rand.Read(salt)
	dek := randKey()

	recovery := simulateZNEncryptDEK("legacy", salt, dek, 1)
	recovered, err := recoverDEK("legacy", recovery)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(dek, recovered) {
		t.Fatal("DEK v1 mismatch")
	}
}

// ─── Full DEK mode roundtrip ────────────────────────────────

func TestDEKModeFullRoundtrip(t *testing.T) {
	password := "master-pass"
	salt := make([]byte, 16)
	rand.Read(salt)
	dek := randKey()

	// ZN encrypts DEK
	recovery := simulateZNEncryptDEK(password, salt, dek, 2)

	// VN encrypts data with DEK in OPFS format
	original := []byte("investigation backup data")
	opfsChunk, _ := buildOPFSEnvelope(original, dek)

	// Recovery tool: password → KEK → DEK → decrypt OPFS
	recoveredDEK, err := recoverDEK(password, recovery)
	if err != nil {
		t.Fatal(err)
	}
	recovered, err := decryptChunk(opfsChunk, recoveredDEK)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(original, recovered) {
		t.Fatal("full roundtrip mismatch")
	}
}

// ─── deriveKey ──────────────────────────────────────────────

func TestDeriveKeyDeterministic(t *testing.T) {
	salt := []byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}
	k1 := deriveKey("p", salt, 600_000)
	k2 := deriveKey("p", salt, 600_000)
	if !bytes.Equal(k1, k2) {
		t.Fatal("non-deterministic")
	}
	k3 := deriveKey("q", salt, 600_000)
	if bytes.Equal(k1, k3) {
		t.Fatal("different passwords same key")
	}
	if len(k1) != keyLen {
		t.Fatalf("len %d", len(k1))
	}
}
