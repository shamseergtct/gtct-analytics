// Second PC ("terminal") mode and LAN discovery.
//
//	GTCTRestaurantPilot.exe --terminal [--background]
//	  For a second PC in the shop. Finds the main POS PC on the network by
//	  itself (UDP broadcast), and serves the POS through a small local proxy at
//	  http://localhost:8788. The browser always opens the same address, so a
//	  changed router/Wi-Fi address on the main PC never needs a new URL, QR or
//	  pairing: the proxy follows the main PC within a few seconds.
//	  --background: start the proxy only (Windows logon), no browser.
//
// The main PC (--host) answers discovery queries on UDP 8790 with its current
// POS address, a random instance id and the shop name.
package main

import (
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	discoveryPort    = 8790
	terminalPort     = 8788
	terminalFolder   = "GTCT\\RestaurantTerminal"
	terminalJSON     = "terminal.json"
	terminalMutex    = "Local\\GTCTRestaurantTerminalMutex"
	discoveryQuery   = "gtct-pos?"
	discoveryApp     = "gtct-pos"
	instanceIDFile   = "instance-id.txt"
	terminalLocalURL = "http://localhost:8788"
)

// ---------- main PC: answer "where is the POS?" ----------

type discoveryReply struct {
	App  string `json:"app"`
	V    int    `json:"v"`
	ID   string `json:"id"`
	Name string `json:"name"`
	URL  string `json:"url"`
}

func hostInstanceID(data string) string {
	path := filepath.Join(data, instanceIDFile)
	if raw, err := os.ReadFile(path); err == nil {
		if id := strings.TrimSpace(string(raw)); len(id) >= 16 {
			return id
		}
	}
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	id := hex.EncodeToString(b)
	_ = os.WriteFile(path, []byte(id+"\n"), 0o644)
	return id
}

// hostShopName asks the running server for the shop display name (best effort).
func hostShopName(base string) string {
	resp, err := insecureHTTPClient().Get(base + "/health")
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	var body struct {
		Shop string `json:"shop"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64*1024)).Decode(&body)
	return strings.TrimSpace(body.Shop)
}

// startDiscoveryResponder runs for the life of the host process.
func startDiscoveryResponder(data string, logf func(string, ...any)) {
	go func() {
		id := hostInstanceID(data)
		var nameMu sync.Mutex
		name, nameURL, nameAt := "", "", time.Time{}
		for {
			conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: discoveryPort})
			if err != nil {
				logf("Discovery: cannot listen on UDP %d (%v); retrying in 30s", discoveryPort, err)
				time.Sleep(30 * time.Second)
				continue
			}
			logf("Discovery: answering second PCs on UDP %d", discoveryPort)
			buf := make([]byte, 512)
			for {
				n, from, err := conn.ReadFromUDP(buf)
				if err != nil {
					logf("Discovery: read failed (%v); reopening", err)
					break
				}
				if strings.TrimSpace(string(buf[:n])) != discoveryQuery {
					continue
				}
				raw, err := os.ReadFile(filepath.Join(data, "current-url.txt"))
				if err != nil {
					continue
				}
				base := strings.TrimRight(strings.TrimSpace(string(raw)), "/")
				// Only a LAN address helps another PC (not loopback).
				if !strings.HasPrefix(base, "https://") {
					continue
				}
				nameMu.Lock()
				if nameURL != base || time.Since(nameAt) > 5*time.Minute {
					if n := hostShopName(base); n != "" {
						name = n
					}
					nameURL, nameAt = base, time.Now()
				}
				reply := discoveryReply{App: discoveryApp, V: 1, ID: id, Name: name, URL: base}
				nameMu.Unlock()
				out, _ := json.Marshal(reply)
				_, _ = conn.WriteToUDP(out, from)
			}
			_ = conn.Close()
			time.Sleep(2 * time.Second)
		}
	}()
}

// ---------- second PC ----------

type terminalPrefs struct {
	InstanceID string `json:"instanceId"`
	ShopName   string `json:"shopName"`
	LastURL    string `json:"lastUrl"`
}

func terminalDataDir() string {
	return filepath.Join(localAppData(), terminalFolder)
}

func loadTerminalPrefs() terminalPrefs {
	var p terminalPrefs
	raw, err := os.ReadFile(filepath.Join(terminalDataDir(), terminalJSON))
	if err == nil {
		_ = json.Unmarshal(raw, &p)
	}
	return p
}

func saveTerminalPrefs(p terminalPrefs) {
	_ = os.MkdirAll(terminalDataDir(), 0o755)
	raw, _ := json.MarshalIndent(p, "", "  ")
	_ = os.WriteFile(filepath.Join(terminalDataDir(), terminalJSON), raw, 0o644)
}

// broadcastAddrs: 255.255.255.255 plus each private interface's own broadcast
// (some routers / Windows setups only pass the directed one).
func broadcastAddrs() []string {
	out := []string{"255.255.255.255"}
	ifaces, err := net.Interfaces()
	if err != nil {
		return out
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, a := range addrs {
			ipn, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipn.IP.To4()
			if ip == nil || len(ipn.Mask) < 4 {
				continue
			}
			if !isPrivateLanIPv4(ip.String()) && !ip.IsLinkLocalUnicast() {
				continue
			}
			mask := ipn.Mask[len(ipn.Mask)-4:]
			b := make(net.IP, 4)
			for i := 0; i < 4; i++ {
				b[i] = ip[i] | ^mask[i]
			}
			out = append(out, b.String())
		}
	}
	return out
}

// discoverPOS asks the network where GTCT POS main PCs are (about 1.5 s).
func discoverPOS(wait time.Duration) []discoveryReply {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
	if err != nil {
		return nil
	}
	defer conn.Close()
	for _, b := range broadcastAddrs() {
		_, _ = conn.WriteToUDP([]byte(discoveryQuery), &net.UDPAddr{IP: net.ParseIP(b), Port: discoveryPort})
	}
	_ = conn.SetReadDeadline(time.Now().Add(wait))
	seen := map[string]discoveryReply{}
	buf := make([]byte, 2048)
	for {
		n, _, err := conn.ReadFromUDP(buf)
		if err != nil {
			break
		}
		var r discoveryReply
		if json.Unmarshal(buf[:n], &r) != nil || r.App != discoveryApp || r.ID == "" {
			continue
		}
		u, err := url.Parse(r.URL)
		if err != nil || u.Scheme != "https" || !isPrivateLanIPv4(u.Hostname()) {
			continue
		}
		seen[r.ID] = r
	}
	out := make([]discoveryReply, 0, len(seen))
	for _, r := range seen {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

type terminal struct {
	mu       sync.Mutex
	prefs    terminalPrefs
	upstream *url.URL // nil while searching
	choices  []discoveryReply
	status   string
	proxy    *httputil.ReverseProxy
	tr       *http.Transport
	logf     func(string, ...any)
	kick     chan struct{} // a proxied request failed: check the main PC now
}

func (t *terminal) current() (*url.URL, terminalPrefs, []discoveryReply, string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.upstream, t.prefs, t.choices, t.status
}

func (t *terminal) setUpstream(r discoveryReply) {
	u, err := url.Parse(strings.TrimRight(r.URL, "/"))
	if err != nil {
		return
	}
	t.mu.Lock()
	changed := t.upstream == nil || t.upstream.String() != u.String()
	t.upstream = u
	t.choices = nil
	t.status = ""
	t.prefs.InstanceID = r.ID
	if r.Name != "" {
		t.prefs.ShopName = r.Name
	}
	t.prefs.LastURL = u.String()
	p := t.prefs
	t.mu.Unlock()
	saveTerminalPrefs(p)
	if changed {
		t.tr.CloseIdleConnections()
		t.logf("Connected to main POS %s (%s)", u.String(), r.Name)
	}
}

func (t *terminal) healthy(base string) bool {
	c := &http.Client{Timeout: 2500 * time.Millisecond, Transport: t.tr}
	resp, err := c.Get(base + "/health")
	if err != nil {
		return false
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	resp.Body.Close()
	return resp.StatusCode == 200
}

// pause waits d, or less when a proxied request has just failed.
func (t *terminal) pause(d time.Duration) {
	select {
	case <-t.kick:
	case <-time.After(d):
	}
}

// watch keeps the proxy pointed at the paired main PC.
func (t *terminal) watch() {
	misses := 0
	for {
		up, prefs, _, _ := t.current()
		if up != nil && t.healthy(up.String()) {
			misses = 0
			t.pause(4 * time.Second)
			continue
		}
		if up != nil {
			misses++
			// One missed check can be a busy moment; search after two.
			if misses < 2 {
				time.Sleep(1 * time.Second)
				continue
			}
			t.logf("Main POS %s not answering; searching the network", up.String())
			t.mu.Lock()
			t.upstream = nil
			t.mu.Unlock()
		}
		found := discoverPOS(1500 * time.Millisecond)
		var pick *discoveryReply
		if prefs.InstanceID != "" {
			for i := range found {
				if found[i].ID == prefs.InstanceID {
					pick = &found[i]
				}
			}
		} else if len(found) == 1 {
			pick = &found[0]
		}
		// The main PC may still announce an address whose server is restarting:
		// only switch to it once it really answers.
		if pick != nil && t.healthy(strings.TrimRight(pick.URL, "/")) {
			t.setUpstream(*pick)
			misses = 0
			continue
		}
		if pick != nil {
			found = []discoveryReply{*pick}
		}
		t.mu.Lock()
		if prefs.InstanceID == "" && len(found) > 1 {
			t.choices = found
			t.status = "choose"
		} else {
			t.choices = found
			t.status = "searching"
		}
		t.mu.Unlock()
		time.Sleep(3 * time.Second)
	}
}

func (t *terminal) rewriteToUpstream(v, upstream string) string {
	if strings.HasPrefix(v, terminalLocalURL) {
		return upstream + strings.TrimPrefix(v, terminalLocalURL)
	}
	if strings.HasPrefix(v, "http://127.0.0.1:8788") {
		return upstream + strings.TrimPrefix(v, "http://127.0.0.1:8788")
	}
	return v
}

func (t *terminal) handler() http.Handler {
	t.proxy = &httputil.ReverseProxy{
		Transport:     t.tr,
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			up, _, _, _ := t.current()
			if up == nil {
				return
			}
			pr.SetURL(up)
			pr.Out.Host = up.Host
			base := up.String()
			if o := pr.In.Header.Get("Origin"); o != "" {
				pr.Out.Header.Set("Origin", t.rewriteToUpstream(o, base))
			}
			if r := pr.In.Header.Get("Referer"); r != "" {
				pr.Out.Header.Set("Referer", t.rewriteToUpstream(r, base))
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			// The browser talks plain http to localhost: drop Secure/Domain from cookies.
			if cookies := resp.Header.Values("Set-Cookie"); len(cookies) > 0 {
				resp.Header.Del("Set-Cookie")
				for _, c := range cookies {
					parts := strings.Split(c, ";")
					kept := parts[:1]
					for _, p := range parts[1:] {
						k := strings.ToLower(strings.TrimSpace(strings.SplitN(p, "=", 2)[0]))
						if k == "secure" || k == "domain" {
							continue
						}
						kept = append(kept, p)
					}
					resp.Header.Add("Set-Cookie", strings.Join(kept, ";"))
				}
			}
			if loc := resp.Header.Get("Location"); loc != "" {
				if up, _, _, _ := t.current(); up != nil && strings.HasPrefix(loc, up.String()) {
					resp.Header.Set("Location", terminalLocalURL+strings.TrimPrefix(loc, up.String()))
				}
			}
			// Never let the browser pin the POS to HTTPS on localhost.
			resp.Header.Del("Strict-Transport-Security")
			// POS pages get a small "Reconnecting…" cover for when the main PC drops.
			if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html") &&
				resp.Header.Get("Content-Encoding") == "" && resp.StatusCode == 200 {
				raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
				resp.Body.Close()
				if err != nil {
					return err
				}
				tag := []byte(`<script src="/__gtct/overlay.js" defer></script>`)
				if i := strings.LastIndex(strings.ToLower(string(raw)), "</body>"); i >= 0 {
					raw = append(raw[:i], append(tag, raw[i:]...)...)
				} else {
					raw = append(raw, tag...)
				}
				resp.Body = io.NopCloser(strings.NewReader(string(raw)))
				resp.ContentLength = int64(len(raw))
				resp.Header.Set("Content-Length", fmt.Sprint(len(raw)))
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			t.logf("Proxy error %s: %v", r.URL.Path, err)
			select {
			case t.kick <- struct{}{}:
			default:
			}
			t.waitingPage(w, r)
		},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/__gtct/status", func(w http.ResponseWriter, r *http.Request) {
		up, prefs, choices, status := t.current()
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		u := ""
		if up != nil {
			u = up.String()
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"app": "gtct-terminal", "connected": up != nil, "url": u,
			"shop": prefs.ShopName, "status": status, "choices": choices,
		})
	})
	mux.HandleFunc("/__gtct/overlay.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = io.WriteString(w, overlayJS)
	})
	mux.HandleFunc("/__gtct/choose", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Redirect(w, r, "/", http.StatusSeeOther)
			return
		}
		id := r.FormValue("id")
		_, _, choices, _ := t.current()
		for _, c := range choices {
			if c.ID == id {
				t.setUpstream(c)
			}
		}
		http.Redirect(w, r, "/", http.StatusSeeOther)
	})
	mux.HandleFunc("/__gtct/forget", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Redirect(w, r, "/", http.StatusSeeOther)
			return
		}
		t.mu.Lock()
		t.prefs = terminalPrefs{}
		t.upstream = nil
		t.mu.Unlock()
		saveTerminalPrefs(terminalPrefs{})
		http.Redirect(w, r, "/", http.StatusSeeOther)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		// Only this PC may use the proxy (DNS-rebinding guard).
		host := strings.ToLower(r.Host)
		if host != "localhost:8788" && host != "127.0.0.1:8788" {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		if up, _, _, _ := t.current(); up == nil {
			t.waitingPage(w, r)
			return
		}
		t.proxy.ServeHTTP(w, r)
	})
	return mux
}

func (t *terminal) waitingPage(w http.ResponseWriter, r *http.Request) {
	_, prefs, choices, status := t.current()
	accept := r.Header.Get("Accept")
	if r.Method != http.MethodGet || !strings.Contains(accept, "text/html") {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]string{
			"error": "Main POS PC not reachable. Reconnecting automatically…",
		})
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusServiceUnavailable)
	var body strings.Builder
	if status == "choose" && len(choices) > 1 {
		body.WriteString(`<h1>Which shop is this PC for?</h1><p>More than one GTCT POS was found on this network. Tap your shop once — this PC remembers it.</p>`)
		for _, c := range choices {
			name := c.Name
			if name == "" {
				name = "GTCT POS"
			}
			u, _ := url.Parse(c.URL)
			host := ""
			if u != nil {
				host = u.Hostname()
			}
			body.WriteString(fmt.Sprintf(`<form method="post" action="/__gtct/choose"><input type="hidden" name="id" value="%s"><button class="pick">%s<small>%s</small></button></form>`,
				html.EscapeString(c.ID), html.EscapeString(name), html.EscapeString(host)))
		}
	} else {
		shop := prefs.ShopName
		if shop == "" {
			shop = "the main POS PC"
		}
		body.WriteString(`<div class="spin"></div><h1>Looking for the GTCT POS…</h1>`)
		body.WriteString(`<p>Connecting to <b>` + html.EscapeString(shop) + `</b>. This page opens the POS by itself as soon as it is found.</p>`)
		body.WriteString(`<ul><li>Is the main POS PC switched on?</li><li>Are both PCs on the same Wi‑Fi / router (or cable)?</li></ul>`)
		if prefs.InstanceID != "" {
			body.WriteString(`<form method="post" action="/__gtct/forget" onsubmit="return confirm('Use a different main POS PC?')"><button class="link">Connect to a different main POS PC</button></form>`)
		}
	}
	page := `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>GTCT POS — connecting</title>
<style>body{font-family:system-ui,Segoe UI,sans-serif;background:#f4f6fb;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:#fff;border-radius:20px;padding:36px 40px;max-width:520px;box-shadow:0 10px 40px #0f172a14;text-align:center}
h1{font-size:24px;margin:12px 0}p,li{color:#475569;line-height:1.5}ul{text-align:left;display:inline-block}
.spin{width:44px;height:44px;border:5px solid #dbe3f3;border-top-color:#1d4ed8;border-radius:50%;margin:auto;animation:s 1s linear infinite}@keyframes s{to{transform:rotate(360deg)}}
.pick{display:block;width:100%;margin:10px 0;padding:16px;font-size:18px;font-weight:700;border-radius:14px;border:2px solid #1d4ed8;background:#eef3ff;color:#1d4ed8;cursor:pointer}
.pick small{display:block;font-weight:500;color:#64748b;font-size:13px}.link{background:none;border:0;color:#1d4ed8;text-decoration:underline;cursor:pointer;font-size:14px;margin-top:8px}</style></head>
<body><main>` + body.String() + `</main>
<script>setInterval(async()=>{try{const s=await (await fetch('/__gtct/status',{cache:'no-store'})).json();if(s.connected)location.reload();else if(s.status==='choose'&&!document.querySelector('.pick'))location.reload();}catch(e){}},2000)</script>
</body></html>`
	_, _ = io.WriteString(w, page)
}

// overlayJS covers the POS page while the main PC is unreachable and reloads it
// when the connection is back (so staff never see a half-loaded page).
const overlayJS = `(function(){
  var lost=false, el=null;
  function show(){
    if(el) return;
    // A modal <dialog> sits in the browser's top layer: above every POS popup.
    el=document.createElement('dialog');
    el.setAttribute('role','alert');
    el.addEventListener('cancel',function(e){e.preventDefault();});
    el.style.cssText='border:0;padding:0;background:transparent;max-width:none;max-height:none;width:100vw;height:100vh;display:grid;place-items:center;font-family:system-ui,Segoe UI,sans-serif';
    el.innerHTML='<div style="background:#fff;border-radius:18px;padding:28px 34px;text-align:center;max-width:420px"><div style="width:40px;height:40px;margin:auto;border:5px solid #dbe3f3;border-top-color:#1d4ed8;border-radius:50%;animation:gtctspin 1s linear infinite"></div><h2 style="margin:14px 0 6px;font-size:22px;color:#0f172a">Reconnecting to the main POS PC…</h2><p style="margin:0;color:#475569">Please wait. This screen comes back by itself.</p></div><style>@keyframes gtctspin{to{transform:rotate(360deg)}}</style>';
    var st=document.createElement('style');
    st.textContent='dialog[data-gtct]::backdrop{background:rgba(15,23,42,.72)}';
    el.setAttribute('data-gtct','1');
    document.head.appendChild(st);
    document.body.appendChild(el);
    try{ el.showModal(); }catch(e){ el.setAttribute('open',''); }
  }
  async function tick(){
    try{
      var s=await (await fetch('/__gtct/status',{cache:'no-store'})).json();
      if(!s.connected){ lost=true; show(); }
      else if(lost){ location.reload(); }
    }catch(e){}
  }
  setInterval(tick,2000);
})();`

func terminalAlreadyRunning() bool {
	c := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := c.Get(terminalLocalURL + "/__gtct/status")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var s struct {
		App string `json:"app"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64*1024)).Decode(&s)
	return s.App == "gtct-terminal"
}

func runTerminal(background bool) {
	if terminalAlreadyRunning() {
		if !background {
			_ = openBrowser(terminalLocalURL + "/")
		}
		return
	}
	if !background {
		// The icon: start the proxy as its own hidden process (it must keep running
		// after this one ends), wait for it, then open the browser.
		exe, err := os.Executable()
		if err == nil {
			cmd := exec.Command(exe, "--terminal", "--background")
			cmd.Dir = filepath.Dir(exe)
			cmd.SysProcAttr = &syscall.SysProcAttr{
				HideWindow:    true,
				CreationFlags: 0x00000008 | 0x00000200 | 0x08000000, // DETACHED | NEW_GROUP | NO_WINDOW
			}
			if cmd.Start() == nil {
				_ = cmd.Process.Release()
				for i := 0; i < 50 && !terminalAlreadyRunning(); i++ {
					time.Sleep(200 * time.Millisecond)
				}
				_ = openBrowser(terminalLocalURL + "/")
				return
			}
		}
		// Could not start a separate process: serve from this one.
	}
	if !claimNamedMutex(terminalMutex) {
		return // another copy is starting / running
	}
	serveTerminal(!background)
}

// claimNamedMutex keeps one terminal proxy per Windows user session.
func claimNamedMutex(name string) bool {
	p, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return true
	}
	handle, _, callErr := procCreateMutexW.Call(0, 0, uintptr(unsafe.Pointer(p)))
	if handle == 0 {
		return true
	}
	if callErr == syscall.ERROR_ALREADY_EXISTS {
		return false
	}
	terminalMutexHandle = handle
	return true
}

var terminalMutexHandle uintptr

func serveTerminal(openUI bool) {
	dir := terminalDataDir()
	_ = os.MkdirAll(filepath.Join(dir, "logs"), 0o755)
	logFile, err := os.OpenFile(filepath.Join(dir, "logs", "terminal.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		logFile = os.Stderr
	}
	logf := func(format string, args ...any) {
		line := fmt.Sprintf(time.Now().Format("2006-01-02 15:04:05")+" "+format+"\n", args...)
		_, _ = io.WriteString(logFile, line)
	}
	t := &terminal{
		prefs: loadTerminalPrefs(),
		logf:  logf,
		kick:  make(chan struct{}, 1),
		tr: &http.Transport{
			TLSClientConfig:       &tls.Config{InsecureSkipVerify: true}, // main PC's self-signed TEST cert
			DialContext:           (&net.Dialer{Timeout: 3 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			MaxIdleConnsPerHost:   16,
			IdleConnTimeout:       60 * time.Second,
			ResponseHeaderTimeout: 60 * time.Second,
		},
	}
	// Last known address first: usually still right, so the POS opens at once.
	if t.prefs.LastURL != "" && t.healthy(t.prefs.LastURL) {
		if u, err := url.Parse(t.prefs.LastURL); err == nil {
			t.upstream = u
		}
	}
	go t.watch()
	srv := &http.Server{
		Addr:              fmt.Sprintf("127.0.0.1:%d", terminalPort),
		Handler:           t.handler(),
		ReadHeaderTimeout: 15 * time.Second,
	}
	ln, err := net.Listen("tcp", srv.Addr)
	if err != nil {
		logf("Cannot listen on %s: %v", srv.Addr, err)
		fatal(fmt.Sprintf("GTCT POS could not start on this PC (port %d is busy).\nRestart the PC and try again.", terminalPort))
	}
	logf("Terminal proxy on %s (paired with %q)", terminalLocalURL, t.prefs.ShopName)
	if openUI {
		_ = openBrowser(terminalLocalURL + "/")
	}
	_ = srv.Serve(ln)
}
