// WebDAV backend for vault-recovery.
// Pure HTTP — GET and PROPFIND with Basic Auth.
// Supports Nextcloud, ownCloud, Synology, generic WebDAV.

package main

import (
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

type WebDAVBackend struct {
	baseURL  string
	username string
	password string
	http     *http.Client
}

func NewWebDAVBackend(serverURL, path, username, password string) *WebDAVBackend {
	base := strings.TrimRight(serverURL, "/")
	if path != "" {
		base += "/" + strings.Trim(path, "/")
	}

	if !strings.HasPrefix(base, "https://") {
		fmt.Fprintf(os.Stderr, "WARNING: WebDAV URL does not use HTTPS. Credentials will be sent in cleartext.\n")
	}

	return &WebDAVBackend{
		baseURL:  base,
		username: username,
		password: password,
		http:     &http.Client{Timeout: 60 * time.Second},
	}
}

func (w *WebDAVBackend) Get(path string) ([]byte, error) {
	req, err := http.NewRequest("GET", w.fullURL(path), nil)
	if err != nil {
		return nil, err
	}
	w.auth(req)

	resp, err := w.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("WebDAV GET %s: %w", path, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == 404 {
		return nil, fmt.Errorf("WebDAV: not found: %s", path)
	}
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("WebDAV GET %s: HTTP %d", path, resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}

func (w *WebDAVBackend) List(prefix string) ([]string, error) {
	propfindBody := `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>`

	req, err := http.NewRequest("PROPFIND", w.fullURL(prefix), strings.NewReader(propfindBody))
	if err != nil {
		return nil, err
	}
	w.auth(req)
	req.Header.Set("Depth", "1")
	req.Header.Set("Content-Type", "application/xml")

	resp, err := w.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("WebDAV PROPFIND %s: %w", prefix, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != 207 && resp.StatusCode != 200 {
		return nil, fmt.Errorf("WebDAV PROPFIND %s: HTTP %d", prefix, resp.StatusCode)
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}

	return parsePropfind(body, w.baseURL, prefix)
}

func (w *WebDAVBackend) fullURL(path string) string {
	if path == "" {
		return w.baseURL + "/"
	}
	return w.baseURL + "/" + path
}

func (w *WebDAVBackend) auth(req *http.Request) {
	req.SetBasicAuth(w.username, w.password)
	req.Header.Set("OCS-APIREQUEST", "true") // Nextcloud
}

// ─── PROPFIND XML parsing ───────────────────────────────────

type multistatus struct {
	Responses []davResponse `xml:"response"`
}

type davResponse struct {
	Href     string      `xml:"href"`
	Propstat []propstat  `xml:"propstat"`
}

type propstat struct {
	Prop struct {
		ResourceType resourceType `xml:"resourcetype"`
	} `xml:"prop"`
}

type resourceType struct {
	Collection *struct{} `xml:"collection"`
}

func parsePropfind(data []byte, baseURL, prefix string) ([]string, error) {
	var ms multistatus
	if err := xml.Unmarshal(data, &ms); err != nil {
		return nil, fmt.Errorf("parse PROPFIND XML: %w", err)
	}

	basePath := ""
	if u, err := url.Parse(baseURL); err == nil {
		basePath = strings.TrimRight(u.Path, "/")
	}

	var paths []string
	for _, r := range ms.Responses {
		// Skip collections (directories)
		isDir := false
		for _, ps := range r.Propstat {
			if ps.Prop.ResourceType.Collection != nil {
				isDir = true
				break
			}
		}
		if isDir {
			continue
		}

		href, _ := url.PathUnescape(r.Href)
		href = strings.TrimRight(href, "/")

		// Strip base path to get relative path
		if basePath != "" && strings.HasPrefix(href, basePath) {
			href = strings.TrimPrefix(href[len(basePath):], "/")
		} else {
			href = strings.TrimPrefix(href, "/")
		}

		if href == "" {
			continue
		}

		// Only include files under the requested prefix
		if prefix != "" {
			cleanPrefix := strings.TrimRight(prefix, "/")
			if !strings.HasPrefix(href, cleanPrefix) {
				continue
			}
		}

		paths = append(paths, href)
	}

	return paths, nil
}
