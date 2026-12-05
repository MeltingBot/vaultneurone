// Minimal S3 client using AWS Signature V4 — no external SDK needed.
// Supports any S3-compatible service (AWS, OVH, Scaleway, MinIO, B2).

package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"
)

type S3Client struct {
	endpoint  string
	bucket    string
	accessKey string
	secretKey string
	region    string
	http      *http.Client
}

func NewS3Client(endpoint, bucket, accessKey, secretKey, region string) (*S3Client, error) {
	ep := endpoint
	if !strings.HasPrefix(ep, "http") {
		ep = "https://" + ep
	}
	ep = strings.TrimRight(ep, "/")

	if strings.HasPrefix(ep, "http://") {
		fmt.Fprintf(os.Stderr, "WARNING: S3 endpoint uses HTTP. Credentials will be sent in cleartext.\n")
	}

	return &S3Client{
		endpoint:  ep,
		bucket:    bucket,
		accessKey: accessKey,
		secretKey: secretKey,
		region:    region,
		http:      &http.Client{Timeout: 60 * time.Second},
	}, nil
}

func (c *S3Client) GetObject(key string) ([]byte, error) {
	u := fmt.Sprintf("%s/%s/%s", c.endpoint, c.bucket, url.PathEscape(key))
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		return nil, err
	}
	c.signV4(req, nil)

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("S3 GET %s: HTTP %d", key, resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}

type listResult struct {
	XMLName  xml.Name     `xml:"ListBucketResult"`
	Contents []s3Object   `xml:"Contents"`
	IsTrunc  bool         `xml:"IsTruncated"`
	NextCont string       `xml:"NextContinuationToken"`
}

type s3Object struct {
	Key string `xml:"Key"`
}

func (c *S3Client) ListObjects(prefix string) ([]string, error) {
	var keys []string
	contToken := ""

	for {
		params := url.Values{
			"list-type": {"2"},
			"prefix":    {prefix},
		}
		if contToken != "" {
			params.Set("continuation-token", contToken)
		}

		u := fmt.Sprintf("%s/%s?%s", c.endpoint, c.bucket, params.Encode())
		req, err := http.NewRequest("GET", u, nil)
		if err != nil {
			return nil, err
		}
		c.signV4(req, nil)

		resp, err := c.http.Do(req)
		if err != nil {
			return nil, err
		}
		body, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != 200 {
			return nil, fmt.Errorf("S3 LIST: HTTP %d", resp.StatusCode)
		}

		var result listResult
		if err := xml.Unmarshal(body, &result); err != nil {
			return nil, fmt.Errorf("parse S3 list: %w", err)
		}
		for _, obj := range result.Contents {
			keys = append(keys, obj.Key)
		}
		if !result.IsTrunc {
			break
		}
		contToken = result.NextCont
	}
	return keys, nil
}

// ─── AWS Signature V4 ──────────────────────────────────────

func (c *S3Client) signV4(req *http.Request, payload []byte) {
	now := time.Now().UTC()
	datestamp := now.Format("20060102")
	amzdate := now.Format("20060102T150405Z")

	req.Header.Set("x-amz-date", amzdate)
	req.Header.Set("x-amz-content-sha256", hashSHA256(payload))

	// Canonical request
	canonicalURI := req.URL.Path
	if canonicalURI == "" {
		canonicalURI = "/"
	}
	canonicalQuery := req.URL.Query().Encode()

	// Signed headers
	signedHeaders := "host;x-amz-content-sha256;x-amz-date"
	canonicalHeaders := fmt.Sprintf("host:%s\nx-amz-content-sha256:%s\nx-amz-date:%s\n",
		req.URL.Host, hashSHA256(payload), amzdate)

	// Add any extra headers
	var headerKeys []string
	for k := range req.Header {
		lk := strings.ToLower(k)
		if lk == "host" || strings.HasPrefix(lk, "x-amz-") {
			headerKeys = append(headerKeys, lk)
		}
	}
	sort.Strings(headerKeys)

	if len(headerKeys) > 0 {
		var hb strings.Builder
		for _, k := range headerKeys {
			if k == "host" {
				hb.WriteString(fmt.Sprintf("host:%s\n", req.URL.Host))
			} else {
				hb.WriteString(fmt.Sprintf("%s:%s\n", k, strings.TrimSpace(req.Header.Get(k))))
			}
		}
		canonicalHeaders = hb.String()
		signedHeaders = strings.Join(headerKeys, ";")
	}

	canonicalRequest := strings.Join([]string{
		req.Method,
		canonicalURI,
		canonicalQuery,
		canonicalHeaders,
		signedHeaders,
		hashSHA256(payload),
	}, "\n")

	// String to sign
	scope := fmt.Sprintf("%s/%s/s3/aws4_request", datestamp, c.region)
	stringToSign := fmt.Sprintf("AWS4-HMAC-SHA256\n%s\n%s\n%s",
		amzdate, scope, hashSHA256([]byte(canonicalRequest)))

	// Signing key
	kDate := hmacSHA256([]byte("AWS4"+c.secretKey), []byte(datestamp))
	kRegion := hmacSHA256(kDate, []byte(c.region))
	kService := hmacSHA256(kRegion, []byte("s3"))
	kSigning := hmacSHA256(kService, []byte("aws4_request"))

	signature := hex.EncodeToString(hmacSHA256(kSigning, []byte(stringToSign)))

	authHeader := fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		c.accessKey, scope, signedHeaders, signature)

	req.Header.Set("Authorization", authHeader)
}

func hmacSHA256(key, data []byte) []byte {
	h := hmac.New(sha256.New, key)
	h.Write(data)
	return h.Sum(nil)
}

func hashSHA256(data []byte) string {
	h := sha256.Sum256(data)
	return hex.EncodeToString(h[:])
}
