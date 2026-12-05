// vault-recovery — Standalone VaultNeurone backup recovery tool.
//
// Recovers encrypted backups from an S3-compatible backend or local directory
// using only a password. No VaultNeurone or ZeroNeurone installation needed.
//
// Supports both encryption modes:
//   - Standalone mode: uses vault password directly (PBKDF2 → VEK)
//   - DEK mode: uses ZN master password (PBKDF2 → KEK → decrypt DEK)
//
// Usage:
//   vault-recovery --backend s3 --endpoint s3.gra.io.cloud.ovh.net --bucket my-vault \
//     --access-key KEY --secret-key SECRET --prefix vault/ --password "my password"
//
//   vault-recovery --backend fs --path /path/to/vault-files --password "my password"

package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"golang.org/x/crypto/pbkdf2"
	"golang.org/x/term"
)

// ─── Encryption formats ─────────────────────────────────────

const (
	// VN envelope (standalone mode)
	vnMagic0     = 0x56 // 'V'
	vnMagic1     = 0x4E // 'N'
	vnVersion    = 0x01
	vnHeaderSize = 16 // magic(2) + version(1) + reserved(1) + IV(12)

	// OPFS envelope (DEK mode)
	opfsMagic0     = 0xE3
	opfsMagic1     = 0xE3
	opfsHeaderSize = 14 // magic(2) + IV(12)

	ivLen    = 12
	keyLen   = 32 // AES-256
)

// PBKDF2 iterations per schema version
var pbkdf2Iterations = map[int]int{
	1: 100_000, // legacy
	2: 600_000, // NIST SP 800-132 (2023)
}

// ─── Remote structures (mirrors TypeScript types) ───────────

type DEKRecovery struct {
	Salt         string `json:"salt"`         // base64, 16 bytes
	EncryptedDEK string `json:"encryptedDEK"` // base64
	DEKIV        string `json:"dekIV"`        // base64, 12 bytes
	Version      int    `json:"version"`      // 1 or 2
}

type VaultMeta struct {
	Version        string       `json:"version"`
	VaultID        string       `json:"vaultId"`
	EncryptionMode string       `json:"encryptionMode"`
	VekSalt        string       `json:"vekSalt,omitempty"`
	DEKRecovery    *DEKRecovery `json:"dekRecovery,omitempty"`
}

type RemoteIndex struct {
	Version string             `json:"version"`
	VaultID string             `json:"vaultId"`
	Entries []RemoteIndexEntry `json:"entries"`
}

type RemoteIndexEntry struct {
	DossierHash   string `json:"dossierHash"`
	RealDossierID string `json:"realDossierId"`
	DossierName   string `json:"dossierName"`
	LastBackupAt  string `json:"lastBackupAt"`
	SnapshotCount int    `json:"snapshotCount"`
}

type RemoteManifest struct {
	Version     string          `json:"version"`
	VaultID     string          `json:"vaultId"`
	DossierHash string          `json:"dossierHash"`
	CreatedAt   string          `json:"createdAt"`
	Snapshots   []SnapshotEntry `json:"snapshots"`
}

type SnapshotEntry struct {
	SnapshotID       string           `json:"snapshotId"`
	Timestamp        string           `json:"timestamp"`
	Type             string           `json:"type"`
	ParentSnapshotID *string          `json:"parentSnapshotId"`
	Chunks           []ChunkRef       `json:"chunks"`
	TotalSize        int64            `json:"totalSize"`
	Metadata         SnapshotMetadata `json:"metadata"`
}

type ChunkRef struct {
	ChunkID string `json:"chunkId"`
	Path    string `json:"path"`
	Size    int64  `json:"size"`
	Order   int    `json:"order"`
}

type SnapshotMetadata struct {
	ElementCount int `json:"elementCount"`
	LinkCount    int `json:"linkCount"`
	AssetCount   int `json:"assetCount"`
}

// ─── Storage backend interface ──────────────────────────────

type Backend interface {
	Get(path string) ([]byte, error)
	List(prefix string) ([]string, error)
}

// ─── Local filesystem backend ───────────────────────────────

type FSBackend struct {
	root string
}

func (f *FSBackend) Get(path string) ([]byte, error) {
	full, err := f.safePath(path)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(full)
}

// safePath resolves a relative path within the root and rejects traversals.
func (f *FSBackend) safePath(rel string) (string, error) {
	full, err := filepath.Abs(filepath.Join(f.root, rel))
	if err != nil {
		return "", fmt.Errorf("resolve path: %w", err)
	}
	root, err := filepath.Abs(f.root)
	if err != nil {
		return "", fmt.Errorf("resolve root: %w", err)
	}
	if !strings.HasPrefix(full, root+string(filepath.Separator)) && full != root {
		return "", fmt.Errorf("path traversal blocked: %s", rel)
	}
	return full, nil
}

func (f *FSBackend) List(prefix string) ([]string, error) {
	dir := filepath.Join(f.root, prefix)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var result []string
	for _, e := range entries {
		result = append(result, prefix+e.Name())
	}
	return result, nil
}

// ─── S3 backend ─────────────────────────────────────────────

type S3Backend struct {
	client *S3Client
	prefix string
}

func (s *S3Backend) Get(path string) ([]byte, error) {
	return s.client.GetObject(s.prefix + path)
}

func (s *S3Backend) List(prefix string) ([]string, error) {
	keys, err := s.client.ListObjects(s.prefix + prefix)
	if err != nil {
		return nil, err
	}
	var result []string
	for _, k := range keys {
		result = append(result, strings.TrimPrefix(k, s.prefix))
	}
	return result, nil
}

// ─── Crypto ─────────────────────────────────────────────────

// deriveKey derives a 256-bit key from password + salt using PBKDF2-SHA256.
func deriveKey(password string, salt []byte, iterations int) []byte {
	return pbkdf2.Key([]byte(password), salt, iterations, keyLen, sha256.New)
}

// decryptAESGCM decrypts AES-256-GCM ciphertext with the given key and IV.
func decryptAESGCM(ciphertext, key, iv []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("AES init: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("GCM init: %w", err)
	}
	plaintext, err := gcm.Open(nil, iv, ciphertext, nil)
	if err != nil {
		return nil, fmt.Errorf("decrypt: %w", err)
	}
	return plaintext, nil
}

// decryptChunk auto-detects the envelope format (VN or OPFS) and decrypts.
func decryptChunk(envelope []byte, key []byte) ([]byte, error) {
	if len(envelope) < 2 {
		return nil, errors.New("envelope too short")
	}

	// VN format: 0x56 0x4E
	if envelope[0] == vnMagic0 && envelope[1] == vnMagic1 {
		if len(envelope) < vnHeaderSize {
			return nil, errors.New("VN envelope too short")
		}
		if envelope[2] != vnVersion {
			return nil, fmt.Errorf("unsupported VN version: %d", envelope[2])
		}
		iv := envelope[4:16]
		ciphertext := envelope[16:]
		return decryptAESGCM(ciphertext, key, iv)
	}

	// OPFS format: 0xE3 0xE3
	if envelope[0] == opfsMagic0 && envelope[1] == opfsMagic1 {
		if len(envelope) < opfsHeaderSize {
			return nil, errors.New("OPFS envelope too short")
		}
		iv := envelope[2:14]
		ciphertext := envelope[14:]
		return decryptAESGCM(ciphertext, key, iv)
	}

	return nil, fmt.Errorf("unknown envelope format (magic: 0x%02X 0x%02X)", envelope[0], envelope[1])
}

// recoverDEK decrypts the DEK from recovery metadata using the master password.
// Returns the raw 32-byte DEK.
func recoverDEK(password string, recovery *DEKRecovery) ([]byte, error) {
	salt, err := base64.StdEncoding.DecodeString(recovery.Salt)
	if err != nil {
		return nil, fmt.Errorf("invalid salt: %w", err)
	}
	encDEK, err := base64.StdEncoding.DecodeString(recovery.EncryptedDEK)
	if err != nil {
		return nil, fmt.Errorf("invalid encryptedDEK: %w", err)
	}
	dekIV, err := base64.StdEncoding.DecodeString(recovery.DEKIV)
	if err != nil {
		return nil, fmt.Errorf("invalid dekIV: %w", err)
	}

	iterations, ok := pbkdf2Iterations[recovery.Version]
	if !ok {
		return nil, fmt.Errorf("unknown schema version: %d", recovery.Version)
	}

	fmt.Fprintf(os.Stderr, "Deriving KEK (PBKDF2, %d iterations, schema v%d)...\n", iterations, recovery.Version)
	kek := deriveKey(password, salt, iterations)
	defer wipeBytes(kek)

	dek, err := decryptAESGCM(encDEK, kek, dekIV)
	if err != nil {
		return nil, fmt.Errorf("cannot decrypt DEK (wrong ZN master password?): %w", err)
	}

	if len(dek) != keyLen {
		wipeBytes(dek)
		return nil, fmt.Errorf("unexpected DEK length: %d (expected %d)", len(dek), keyLen)
	}

	return dek, nil
}

// wipeBytes zeroes a byte slice to reduce key material exposure in memory.
func wipeBytes(b []byte) {
	for i := range b {
		b[i] = 0
	}
}

// ─── Snapshot chain resolution ──────────────────────────────

func resolveSnapshotChain(manifest *RemoteManifest, targetID string) ([]SnapshotEntry, error) {
	byID := make(map[string]SnapshotEntry)
	for _, s := range manifest.Snapshots {
		byID[s.SnapshotID] = s
	}

	target, ok := byID[targetID]
	if !ok {
		return nil, fmt.Errorf("snapshot %s not found in manifest", targetID)
	}

	var chain []SnapshotEntry
	visited := make(map[string]bool)
	current := target
	for {
		if visited[current.SnapshotID] {
			return nil, fmt.Errorf("cycle detected in snapshot chain at %s", current.SnapshotID)
		}
		visited[current.SnapshotID] = true
		chain = append([]SnapshotEntry{current}, chain...)
		if current.ParentSnapshotID == nil || *current.ParentSnapshotID == "" {
			break
		}
		parent, ok := byID[*current.ParentSnapshotID]
		if !ok {
			return nil, fmt.Errorf("broken chain: parent %s not found", *current.ParentSnapshotID)
		}
		current = parent
	}
	return chain, nil
}

// ─── Main ───────────────────────────────────────────────────

func main() {
	flag.Usage = func() {
		fmt.Fprintf(os.Stderr, `vault-recovery - Recover VaultNeurone backups without VaultNeurone or ZeroNeurone

REQUIRED:
  --backend string    Storage backend where backups are stored: s3, webdav, or fs
  --password string   Encryption password (vault password or ZN master password)
                      If omitted, you will be prompted securely
                      Can also be set via VAULT_PASSWORD env var

S3 BACKEND (--backend s3):
  --endpoint string   S3-compatible endpoint (e.g. s3.gra.io.cloud.ovh.net)
  --bucket string     Bucket name
  --access-key string Access key ID
  --secret-key string Secret access key
  --region string     Region (default: us-east-1)
  --prefix string     Key prefix inside the bucket

WEBDAV BACKEND (--backend webdav):
  --url string             Server URL (e.g. https://cloud.example.com/remote.php/dav/files/user)
  --username string        WebDAV username
  --webdav-password string WebDAV password
  --webdav-path string     Subfolder on the server

LOCAL FILESYSTEM (--backend fs):
  --path string       Path to a local directory containing previously downloaded vault files

OUTPUT:
  --out string        Directory where recovered .zip files are written (default: current dir)
  --list              List available dossiers and snapshots without recovering
  --dossier string    Recover only this dossier (by name, ID, or hash)
  --snapshot string   Recover a specific snapshot (by ID, default: latest)
`)
	}

	backendType := flag.String("backend", "", "")
	fsPath := flag.String("path", "", "")
	endpoint := flag.String("endpoint", "", "")
	bucket := flag.String("bucket", "", "")
	accessKey := flag.String("access-key", "", "")
	secretKey := flag.String("secret-key", "", "")
	region := flag.String("region", "", "")
	prefix := flag.String("prefix", "", "")
	webdavURL := flag.String("url", "", "")
	webdavUser := flag.String("username", "", "")
	webdavPass := flag.String("webdav-password", "", "")
	webdavPath := flag.String("webdav-path", "", "")
	password := flag.String("password", "", "")
	outDir := flag.String("out", ".", "")
	listOnly := flag.Bool("list", false, "")
	dossierID := flag.String("dossier", "", "")
	snapshotID := flag.String("snapshot", "", "")

	flag.Parse()

	if *backendType == "" {
		fatal("--backend is required (s3, webdav, or fs)")
	}
	// Password resolution: --password flag > VAULT_PASSWORD env > interactive prompt
	if *password == "" {
		if envPw := os.Getenv("VAULT_PASSWORD"); envPw != "" {
			password = &envPw
		} else {
			fmt.Fprintf(os.Stderr, "Password: ")
			pw, err := term.ReadPassword(int(os.Stdin.Fd()))
			fmt.Fprintf(os.Stderr, "\n")
			if err != nil {
				fatal("Cannot read password: %v", err)
			}
			s := string(pw)
			password = &s
		}
	}
	if *password == "" {
		fatal("Password is required (--password, VAULT_PASSWORD env, or interactive prompt)")
	}

	// Init backend
	var backend Backend
	switch *backendType {
	case "fs":
		if *fsPath == "" {
			fatal("--path is required for fs backend")
		}
		backend = &FSBackend{root: *fsPath}
	case "webdav":
		if *webdavURL == "" || *webdavUser == "" || *webdavPass == "" {
			fatal("--url, --username and --webdav-password are required for webdav backend")
		}
		backend = NewWebDAVBackend(*webdavURL, *webdavPath, *webdavUser, *webdavPass)
	case "s3":
		if *endpoint == "" || *bucket == "" || *accessKey == "" || *secretKey == "" {
			fatal("--endpoint, --bucket, --access-key and --secret-key are required for s3 backend")
		}
		rgn := *region
		if rgn == "" {
			rgn = "us-east-1"
		}
		client, err := NewS3Client(*endpoint, *bucket, *accessKey, *secretKey, rgn)
		if err != nil {
			fatal("S3 init: %v", err)
		}
		backend = &S3Backend{client: client, prefix: *prefix}
	default:
		fatal("unknown backend: %s (use s3, webdav, or fs)", *backendType)
	}

	// 1. Read vault-meta.json
	metaBytes, err := backend.Get("vault-meta.json")
	if err != nil {
		fatal("Cannot read vault-meta.json: %v", err)
	}
	var meta VaultMeta
	if err := json.Unmarshal(metaBytes, &meta); err != nil {
		fatal("Invalid vault-meta.json: %v", err)
	}

	// 2. Derive encryption key based on mode
	var dataKey []byte
	defer func() { wipeBytes(dataKey) }()

	switch meta.EncryptionMode {
	case "standalone":
		if meta.VekSalt == "" {
			fatal("vault-meta.json is missing vekSalt")
		}
		salt, err := base64.StdEncoding.DecodeString(meta.VekSalt)
		if err != nil {
			fatal("Invalid vekSalt: %v", err)
		}
		fmt.Fprintf(os.Stderr, "Mode: standalone\n")
		fmt.Fprintf(os.Stderr, "Deriving VEK (PBKDF2, %d iterations)...\n", pbkdf2Iterations[2])
		dataKey = deriveKey(*password, salt, pbkdf2Iterations[2])

	case "dek":
		if meta.DEKRecovery == nil {
			fatal("This vault uses DEK mode but vault-meta.json has no dekRecovery metadata.\n" +
				"This means VaultNeurone was configured before the recovery feature was added,\n" +
				"or api.encryption.getRecoveryMeta() is not yet available in ZeroNeurone.\n\n" +
				"To fix: open VaultNeurone settings in ZeroNeurone and save again.\n" +
				"This will write the recovery metadata to vault-meta.json.")
		}
		fmt.Fprintf(os.Stderr, "Mode: DEK (ZeroNeurone encryption)\n")
		dataKey, err = recoverDEK(*password, meta.DEKRecovery)
		if err != nil {
			fatal("DEK recovery failed: %v", err)
		}
		fmt.Fprintf(os.Stderr, "DEK recovered successfully.\n")

	default:
		fatal("Unknown encryption mode: %s", meta.EncryptionMode)
	}

	// 3. Decrypt index
	indexEnc, err := backend.Get("index.enc")
	if err != nil {
		fatal("Cannot read index.enc: %v", err)
	}
	indexJSON, err := decryptChunk(indexEnc, dataKey)
	if err != nil {
		fatal("Cannot decrypt index.enc (wrong password?): %v", err)
	}
	var index RemoteIndex
	if err := json.Unmarshal(indexJSON, &index); err != nil {
		fatal("Invalid index.enc content: %v", err)
	}

	fmt.Fprintf(os.Stderr, "Vault: %s (%d dossier(s))\n\n", index.VaultID, len(index.Entries))

	// 4. List dossiers
	if *listOnly {
		printIndex(&index, backend, dataKey)
		return
	}

	// 5. Filter dossiers
	entries := index.Entries
	if *dossierID != "" {
		var filtered []RemoteIndexEntry
		for _, e := range entries {
			if e.RealDossierID == *dossierID || e.DossierName == *dossierID || e.DossierHash == *dossierID {
				filtered = append(filtered, e)
			}
		}
		if len(filtered) == 0 {
			fatal("No dossier found matching %q", *dossierID)
		}
		entries = filtered
	}

	// 6. Recover each dossier
	for _, entry := range entries {
		fmt.Fprintf(os.Stderr, "── Recovering: %s ──\n", entry.DossierName)
		if err := recoverDossier(backend, dataKey, entry, *snapshotID, *outDir); err != nil {
			fmt.Fprintf(os.Stderr, "ERROR recovering %s: %v\n", entry.DossierName, err)
			continue
		}
		fmt.Fprintf(os.Stderr, "OK: %s\n\n", entry.DossierName)
	}
}

func printIndex(index *RemoteIndex, backend Backend, key []byte) {
	for i, e := range index.Entries {
		fmt.Printf("[%d] %s (id: %s)\n", i+1, e.DossierName, e.RealDossierID)
		fmt.Printf("    Last backup: %s  Snapshots: %d\n", e.LastBackupAt, e.SnapshotCount)

		manifestPath := e.DossierHash + "/manifest.enc"
		manifestEnc, err := backend.Get(manifestPath)
		if err != nil {
			fmt.Printf("    (cannot read manifest)\n")
			continue
		}
		manifestJSON, err := decryptChunk(manifestEnc, key)
		if err != nil {
			fmt.Printf("    (cannot decrypt manifest)\n")
			continue
		}
		var manifest RemoteManifest
		if err := json.Unmarshal(manifestJSON, &manifest); err != nil {
			continue
		}
		for j, s := range manifest.Snapshots {
			sizeStr := formatSize(s.TotalSize)
			fmt.Printf("    [%d.%d] %s  type=%s  %s  (%d elements, %d links, %d assets)\n",
				i+1, j+1, s.Timestamp, s.Type, sizeStr,
				s.Metadata.ElementCount, s.Metadata.LinkCount, s.Metadata.AssetCount)
			fmt.Printf("          id: %s\n", s.SnapshotID)
		}
		fmt.Println()
	}
}

func recoverDossier(backend Backend, key []byte, entry RemoteIndexEntry, targetSnapshotID string, outDir string) error {
	manifestPath := entry.DossierHash + "/manifest.enc"
	manifestEnc, err := backend.Get(manifestPath)
	if err != nil {
		return fmt.Errorf("read manifest: %w", err)
	}
	manifestJSON, err := decryptChunk(manifestEnc, key)
	if err != nil {
		return fmt.Errorf("decrypt manifest: %w", err)
	}
	var manifest RemoteManifest
	if err := json.Unmarshal(manifestJSON, &manifest); err != nil {
		return fmt.Errorf("parse manifest: %w", err)
	}

	if len(manifest.Snapshots) == 0 {
		return errors.New("no snapshots in manifest")
	}

	// Select snapshot
	var target SnapshotEntry
	if targetSnapshotID != "" {
		found := false
		for _, s := range manifest.Snapshots {
			if s.SnapshotID == targetSnapshotID {
				target = s
				found = true
				break
			}
		}
		if !found {
			return fmt.Errorf("snapshot %s not found", targetSnapshotID)
		}
	} else {
		target = manifest.Snapshots[len(manifest.Snapshots)-1]
	}

	fmt.Fprintf(os.Stderr, "  Snapshot: %s (%s, %s)\n", target.SnapshotID, target.Type, target.Timestamp)

	// Resolve chain (for incremental)
	chain, err := resolveSnapshotChain(&manifest, target.SnapshotID)
	if err != nil {
		return err
	}

	// Collect all chunks in order
	var allChunks []ChunkRef
	for _, snap := range chain {
		allChunks = append(allChunks, snap.Chunks...)
	}
	sort.Slice(allChunks, func(i, j int) bool {
		return allChunks[i].Order < allChunks[j].Order
	})

	// Download, decrypt, reassemble
	fmt.Fprintf(os.Stderr, "  Downloading %d chunk(s)...\n", len(allChunks))

	var assembled []byte
	for i, chunk := range allChunks {
		fmt.Fprintf(os.Stderr, "  [%d/%d] %s\n", i+1, len(allChunks), chunk.Path)
		enc, err := backend.Get(chunk.Path)
		if err != nil {
			return fmt.Errorf("download chunk %s: %w", chunk.Path, err)
		}
		plain, err := decryptChunk(enc, key)
		if err != nil {
			return fmt.Errorf("decrypt chunk %s: %w", chunk.Path, err)
		}
		assembled = append(assembled, plain...)
	}

	// Write output
	safeName := sanitizeFilename(entry.DossierName)
	outPath := filepath.Join(outDir, safeName+".zip")

	if _, err := os.Stat(outPath); err == nil {
		base := filepath.Join(outDir, safeName)
		for n := 1; ; n++ {
			outPath = fmt.Sprintf("%s_%d.zip", base, n)
			if _, err := os.Stat(outPath); os.IsNotExist(err) {
				break
			}
		}
	}

	if err := os.MkdirAll(outDir, 0755); err != nil {
		return fmt.Errorf("create output dir: %w", err)
	}
	if err := os.WriteFile(outPath, assembled, 0644); err != nil {
		return fmt.Errorf("write output: %w", err)
	}

	fmt.Fprintf(os.Stderr, "  Written: %s (%s)\n", outPath, formatSize(int64(len(assembled))))
	return nil
}

// ─── Helpers ────────────────────────────────────────────────

func sanitizeFilename(name string) string {
	replacer := strings.NewReplacer("/", "_", "\\", "_", ":", "_", "*", "_", "?", "_", "\"", "_", "<", "_", ">", "_", "|", "_")
	s := replacer.Replace(name)
	s = strings.TrimSpace(s)
	if s == "" {
		s = "recovered"
	}
	return s
}

func formatSize(bytes int64) string {
	switch {
	case bytes >= 1<<30:
		return fmt.Sprintf("%.1f GB", float64(bytes)/float64(1<<30))
	case bytes >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(bytes)/float64(1<<20))
	case bytes >= 1<<10:
		return fmt.Sprintf("%.1f KB", float64(bytes)/float64(1<<10))
	default:
		return fmt.Sprintf("%d B", bytes)
	}
}

func fatal(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "Error: "+format+"\n", args...)
	os.Exit(1)
}

func readAll(r io.Reader) ([]byte, error) {
	return io.ReadAll(r)
}
