/**
 * Shared Python 3 sandbox bootstrap with comprehensive OpenWebUI-compatible shims:
 * - Safe Python stdlib + dynamic submodule resolution for approved roots
 * - __future__, warnings, logging, dataclasses, enum, abc, zoneinfo, collections.abc, typing_extensions
 * - pydantic / pydantic.v1 / pydantic_settings (BaseModel, Field, validator, field_validator, model_validator, ConfigDict)
 * - fastapi / fastapi.responses / starlette.responses (HTMLResponse, JSONResponse, PlainTextResponse, etc.)
 * - SSRF-safe HTTP clients: requests, httpx, aiohttp, curl_cffi.requests, cloudscraper, urllib3, urllib.request
 * - SSRF-safe dns.resolver (real dnspython if installed, or HTTPS DoH + getaddrinfo fallback)
 * - plotly (real if installed, or full interactive HTML/JSON Plotly shim)
 * - yfinance (real if installed, or Yahoo Finance v8 JSON API shim over SSRF-safe HTTP)
 * - tenacity, cachetools, tabulate, orjson, ujson, open_webui, certifi, dotenv
 * - Safe os / sys / pathlib / socket / platform shims (no host env secrets, no raw FS, no raw socket SSRF)
 */
export const PYTHON_OPENWEBUI_SHIM = `
import __future__, sys as _host_sys, json, inspect, asyncio, math, statistics, re, datetime, decimal, fractions
import collections, collections.abc, itertools, functools, string, textwrap, hashlib, hmac, base64, binascii
import time, uuid, random, csv, io, html, copy, traceback, ipaddress, socket as _host_socket
import warnings, logging, dataclasses, enum, abc, contextlib, contextvars, bisect, heapq, queue, array, pprint
import secrets, ssl, zlib, gzip, bz2, lzma, numbers, operator, codecs, unicodedata, struct, calendar
import difflib, cmath, weakref, threading, graphlib, mimetypes, ast, configparser, fnmatch, shlex, colorsys, errno, stat
import importlib, importlib.util
import html.parser as _html_parser
import html.entities as _html_entities
import email as _email
import email.utils as _email_utils
import email.mime as _email_mime
import email.mime.text as _email_mime_text
import email.mime.multipart as _email_mime_multipart
import concurrent.futures as _concurrent_futures
import urllib.parse, urllib.request, urllib.error, urllib.robotparser
import http, http.client, http.cookies, http.cookiejar
import xml.etree.ElementTree as _et
import xml.dom as _xml_dom
import xml.dom.minidom as _xml_dom_minidom
import typing
import types as _types

_real_import = __import__

try:
    import tomllib as _tomllib
except Exception:
    _tomllib = None

try:
    import zoneinfo as _zoneinfo
except Exception:
    _zoneinfo = None

_OPTIONAL_LIBS = {}
for _opt_name in (
    "numpy",
    "pandas",
    "scipy",
    "bs4",
    "lxml",
    "dateutil",
    "pytz",
    "yaml",
    "jinja2",
    "tabulate",
    "markdown",
    "cachetools",
    "tenacity",
    "openpyxl",
    "regex",
    "cryptography",
    "jwt",
    "typing_extensions",
    "urllib3",
    "dns",
    "plotly",
    "matplotlib",
    "yfinance",
    "orjson",
    "ujson",
):
    try:
        _OPTIONAL_LIBS[_opt_name] = _real_import(_opt_name)
    except Exception:
        pass

for _sub_name in (
    "dateutil.parser",
    "dateutil.tz",
    "dateutil.relativedelta",
    "dns.resolver",
    "dns.exception",
    "dns.rdatatype",
    "plotly.graph_objects",
    "plotly.express",
    "plotly.subplots",
    "plotly.io",
    "matplotlib.pyplot",
    "lxml.etree",
    "lxml.html",
):
    try:
        _OPTIONAL_LIBS[_sub_name] = importlib.import_module(_sub_name)
    except Exception:
        pass

_TOOL_LOGS = []
_TOOL_EMBEDS = []

def _shrink_inline_plotly_html(text_body):
    if not isinstance(text_body, str):
        return ""
    out = text_body
    if len(out) > 150000 and "plotly" in out.lower():
        out = re.sub(
            r"<script[^>]*>[\s\S]{100000,}?</script>",
            '<script src="https://cdn.plot.ly/plotly-2.35.2.min.js"></script>',
            out,
            count=2,
        )
    return out

def _safe_print(*args, **kwargs):
    sep = kwargs.get("sep", " ")
    text = sep.join(str(a) for a in args)
    if len(_TOOL_LOGS) < 50:
        _TOOL_LOGS.append(text[:500])

def _is_blocked_ip(ip_obj):
    return (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )

def _validate_safe_outbound_url(raw_url):
    parsed = urllib.parse.urlparse(str(raw_url).strip())
    if parsed.scheme not in ("http", "https"):
        raise ValueError(f"Blocked URL scheme '{parsed.scheme}': only http/https allowed.")
    host = (parsed.hostname or "").strip().lower().strip("[]")
    if not host:
        raise ValueError("URL must include a hostname.")
    if host in ("localhost", "0.0.0.0", "metadata.google.internal", "169.254.169.254") or host.endswith(".localhost") or host.endswith(".local"):
        raise ValueError(f"Blocked private/metadata host '{host}'.")
    try:
        ip_obj = ipaddress.ip_address(host)
        if _is_blocked_ip(ip_obj):
            raise ValueError(f"Blocked internal IP address '{host}'.")
    except ValueError as ve:
        if "Blocked" in str(ve):
            raise
        try:
            infos = _host_socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), proto=_host_socket.IPPROTO_TCP)
            for info in infos:
                addr = info[4][0].split("%")[0]
                ip_obj = ipaddress.ip_address(addr)
                if _is_blocked_ip(ip_obj):
                    raise ValueError(f"Blocked internal IP resolution for '{host}'.")
        except _host_socket.gaierror:
            pass
    return parsed.geturl()

# --- Pydantic shim (supports v1 & v2 patterns cleanly) ---
class _FieldInfo:
    def __init__(self, default=None, default_factory=None, description="", **kwargs):
        self.default = default
        self.default_factory = default_factory
        self.description = description
        self.extra = kwargs

def _pydantic_field(default=..., *, default_factory=None, description="", **kwargs):
    if default is ...:
        default = None
    return _FieldInfo(default=default, default_factory=default_factory, description=description, **kwargs)

class _BaseModel:
    def __init__(self, **kwargs):
        annotations = {}
        for cls in reversed(type(self).__mro__):
            annotations.update(getattr(cls, "__annotations__", {}))
            for k, v in cls.__dict__.items():
                if k.startswith("_") or callable(v) or isinstance(v, (classmethod, staticmethod, property)):
                    continue
                if k not in annotations:
                    annotations[k] = type(v)
        for field_name in annotations:
            if field_name in kwargs:
                setattr(self, field_name, kwargs[field_name])
                continue
            attr = getattr(type(self), field_name, None)
            if isinstance(attr, _FieldInfo):
                if attr.default_factory is not None:
                    setattr(self, field_name, attr.default_factory())
                else:
                    setattr(self, field_name, copy.deepcopy(attr.default))
            elif attr is not None and not callable(attr):
                setattr(self, field_name, copy.deepcopy(attr))
            else:
                setattr(self, field_name, None)
        for k, v in kwargs.items():
            if not hasattr(self, k):
                setattr(self, k, v)

    def model_dump(self, **kwargs):
        return {k: v for k, v in self.__dict__.items() if not k.startswith("_")}

    def dict(self, **kwargs):
        return self.model_dump()

    def model_dump_json(self, **kwargs):
        return json.dumps(self.model_dump(), default=str)

_pydantic_mod = _types.ModuleType("pydantic")
_pydantic_mod.BaseModel = _BaseModel
_pydantic_mod.BaseSettings = _BaseModel
_pydantic_mod.Field = _pydantic_field
_pydantic_mod.validator = lambda *a, **kw: (lambda fn: fn)
_pydantic_mod.field_validator = lambda *a, **kw: (lambda fn: fn)
_pydantic_mod.model_validator = lambda *a, **kw: (lambda fn: fn)
_pydantic_mod.root_validator = lambda *a, **kw: (lambda fn: fn)
_pydantic_mod.ConfigDict = lambda **kw: kw
_pydantic_mod.SecretStr = str
_pydantic_mod.AnyHttpUrl = str
_pydantic_mod.HttpUrl = str
_pydantic_mod.ValidationError = ValueError

_pydantic_v1_mod = _types.ModuleType("pydantic.v1")
_pydantic_v1_mod.BaseModel = _BaseModel
_pydantic_v1_mod.BaseSettings = _BaseModel
_pydantic_v1_mod.Field = _pydantic_field
_pydantic_v1_mod.validator = _pydantic_mod.validator
_pydantic_v1_mod.root_validator = _pydantic_mod.root_validator
_pydantic_v1_mod.SecretStr = str
_pydantic_mod.v1 = _pydantic_v1_mod

_pydantic_settings_mod = _types.ModuleType("pydantic_settings")
_pydantic_settings_mod.BaseSettings = _BaseModel
_pydantic_settings_mod.SettingsConfigDict = lambda **kw: kw

# --- HTTP clients (requests, httpx, aiohttp, curl_cffi, cloudscraper, urllib3) ---
def _normalize_timeout(timeout_val, default=8.0):
    if timeout_val is None:
        return default
    if isinstance(timeout_val, (tuple, list)):
        nums = [float(x) for x in timeout_val if isinstance(x, (int, float))]
        val = max(nums) if nums else default
    elif hasattr(timeout_val, "total") and getattr(timeout_val, "total") is not None:
        val = float(getattr(timeout_val, "total"))
    elif hasattr(timeout_val, "read") and getattr(timeout_val, "read") is not None:
        val = float(getattr(timeout_val, "read"))
    else:
        try:
            val = float(timeout_val)
        except Exception:
            val = default
    return min(15.0, max(1.0, val))

class _HttpResponse:
    def __init__(self, status_code, headers, body_bytes, url):
        self.status_code = status_code
        self.status = status_code
        self.headers = dict(headers)
        self.content = body_bytes
        self.text = body_bytes.decode("utf-8", errors="replace")
        self.encoding = "utf-8"
        self.reason = ""
        self.url = url
        self.ok = 200 <= status_code < 400

    def json(self):
        return json.loads(self.text)

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError(f"HTTP {self.status_code} error for {self.url}: {self.text[:240]}")

    def close(self):
        return None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

def _http_request(method, url, params=None, headers=None, json_body=None, data=None, timeout=8, verify=True, cookies=None, **kwargs):
    safe_url = _validate_safe_outbound_url(url)
    if params:
        parsed = urllib.parse.urlparse(safe_url)
        existing_qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        if isinstance(params, dict):
            param_items = params.items()
        else:
            param_items = list(params)
        for k, v in param_items:
            if v is not None:
                if isinstance(v, bool):
                    existing_qs[str(k)] = ["true" if v else "false"]
                else:
                    existing_qs[str(k)] = [str(v)]
        new_query = urllib.parse.urlencode(existing_qs, doseq=True)
        safe_url = urllib.parse.urlunparse(parsed._replace(query=new_query))
    req_headers = {"User-Agent": "Mozilla/5.0 (compatible; Arahint-OpenWebUI-Sandbox/1.0)"}
    if headers:
        req_headers.update({str(k): str(v) for k, v in dict(headers).items()})
    if cookies and isinstance(cookies, dict) and "Cookie" not in req_headers and "cookie" not in req_headers:
        req_headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in cookies.items())
    if "json" in kwargs and json_body is None:
        json_body = kwargs.get("json")
    if "content" in kwargs and data is None and json_body is None:
        data = kwargs.get("content")
    body_bytes = None
    if json_body is not None:
        body_bytes = json.dumps(json_body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    elif data is not None:
        if isinstance(data, bytes):
            body_bytes = data
        elif isinstance(data, dict):
            body_bytes = urllib.parse.urlencode(data).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
        else:
            body_bytes = str(data).encode("utf-8")
    req = urllib.request.Request(safe_url, data=body_bytes, headers=req_headers, method=str(method).upper())
    effective_timeout = _normalize_timeout(timeout, 8.0)
    ssl_ctx = None
    if verify is False or kwargs.get("ssl") is False:
        ssl_ctx = ssl._create_unverified_context()
    try:
        with urllib.request.urlopen(req, timeout=effective_timeout, context=ssl_ctx) as resp:
            raw = resp.read(3 * 1024 * 1024)
            return _HttpResponse(resp.status, resp.headers, raw, safe_url)
    except urllib.error.HTTPError as he:
        raw = he.read(256 * 1024)
        return _HttpResponse(he.code, he.headers, raw, safe_url)

_requests_mod = _types.ModuleType("requests")
_requests_mod.request = _http_request
_requests_mod.get = lambda url, **kw: _http_request("GET", url, **kw)
_requests_mod.post = lambda url, data=None, json=None, **kw: _http_request("POST", url, data=data, json_body=json, **kw)
_requests_mod.put = lambda url, data=None, json=None, **kw: _http_request("PUT", url, data=data, json_body=json, **kw)
_requests_mod.patch = lambda url, data=None, json=None, **kw: _http_request("PATCH", url, data=data, json_body=json, **kw)
_requests_mod.delete = lambda url, **kw: _http_request("DELETE", url, **kw)
_requests_mod.head = lambda url, **kw: _http_request("HEAD", url, **kw)
_requests_mod.options = lambda url, **kw: _http_request("OPTIONS", url, **kw)
_requests_mod.Response = _HttpResponse
_requests_mod.RequestException = Exception
_requests_mod.HTTPError = RuntimeError
_requests_mod.Timeout = TimeoutError
_requests_mod.ConnectionError = ConnectionError

class _HttpxHeaders(dict):
    def __init__(self, initial=None):
        super().__init__()
        if initial:
            items = initial.items() if isinstance(initial, dict) else initial
            for k, v in items:
                self[str(k)] = str(v)
    def get(self, key, default=None):
        kl = str(key).lower()
        for k, v in self.items():
            if k.lower() == kl:
                return v
        return default
    def __contains__(self, key):
        kl = str(key).lower()
        return any(k.lower() == kl for k in self.keys())

class _HttpxURL:
    def __init__(self, url=""):
        self._raw = str(url)
        self._parsed = urllib.parse.urlparse(self._raw)
        self.scheme = self._parsed.scheme
        self.host = self._parsed.hostname or ""
        self.port = self._parsed.port
        self.path = self._parsed.path or "/"
        self.query = self._parsed.query.encode("utf-8")
        self.raw_path = (self.path + (("?" + self._parsed.query) if self._parsed.query else "")).encode("utf-8")
        self.netloc = self._parsed.netloc.encode("utf-8")
    def copy_with(self, **kwargs):
        p = self._parsed
        scheme = kwargs.get("scheme", p.scheme)
        netloc = kwargs.get("netloc", p.netloc)
        if "host" in kwargs:
            port = kwargs.get("port", p.port)
            netloc = f"{kwargs['host']}:{port}" if port else str(kwargs["host"])
        path = kwargs.get("path", p.path)
        query = kwargs.get("query", p.query)
        if isinstance(query, bytes):
            query = query.decode("utf-8")
        return _HttpxURL(urllib.parse.urlunparse((scheme, netloc, path, p.params, query, p.fragment)))
    def __str__(self):
        return self._raw
    def __repr__(self):
        return f"URL({self._raw!r})"

class _HttpxRequest:
    def __init__(self, method, url, headers=None, content=None, extensions=None):
        self.method = str(method).upper()
        self.url = url if isinstance(url, _HttpxURL) else _HttpxURL(url)
        self.headers = _HttpxHeaders(headers)
        self.content = content if isinstance(content, bytes) else (str(content).encode("utf-8") if content is not None else b"")
        self.extensions = dict(extensions or {})
    def read(self):
        return self.content

class _Session:
    def __init__(self, headers=None, timeout=8, base_url="", params=None, cookies=None, verify=True, transport=None, mounts=None, **kwargs):
        self.headers = dict(headers) if headers else {}
        self.timeout = timeout
        self.base_url = str(base_url or "").rstrip("/")
        self.params = dict(params) if params else {}
        self.verify = verify
        self.cookies = dict(cookies) if isinstance(cookies, dict) else {}
        self.proxies = dict(kwargs.get("proxies") or {})
        self.transport = transport
        self.mounts = dict(mounts) if mounts else {}
        self.is_closed = False
    def _full_url(self, url):
        s = str(url)
        if self.base_url and s.startswith("/"):
            return f"{self.base_url}{s}"
        return s
    def _prepare_kw(self, kw):
        merged = dict(self.headers)
        if kw.get("headers"):
            merged.update(dict(kw["headers"]))
        kw["headers"] = merged
        if self.params:
            merged_params = dict(self.params)
            if kw.get("params") and isinstance(kw["params"], dict):
                merged_params.update(kw["params"])
            kw["params"] = merged_params
        if "timeout" not in kw:
            kw["timeout"] = self.timeout
        if "verify" not in kw:
            kw["verify"] = getattr(self.transport, "verify", self.verify)
        if "cookies" not in kw and self.cookies:
            kw["cookies"] = self.cookies
        return kw
    def build_request(self, method, url, **kw):
        kw = self._prepare_kw(dict(kw))
        full_url = self._full_url(url)
        if kw.get("params"):
            parsed = urllib.parse.urlparse(full_url)
            qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
            for k, v in dict(kw["params"]).items():
                if v is not None:
                    qs[str(k)] = [str(v)]
            full_url = urllib.parse.urlunparse(parsed._replace(query=urllib.parse.urlencode(qs, doseq=True)))
        content = kw.get("content") or kw.get("data")
        if content is None and kw.get("json") is not None:
            content = json.dumps(kw["json"]).encode("utf-8")
            kw["headers"].setdefault("Content-Type", "application/json")
        return _HttpxRequest(method, full_url, headers=kw.get("headers"), content=content)
    def send(self, request, **kw):
        if self.transport is not None and type(self.transport).handle_request is not _HttpxHTTPTransport.handle_request:
            return self.transport.handle_request(request)
        return _http_request(request.method, str(request.url), headers=dict(request.headers), data=request.content or None, timeout=kw.get("timeout", self.timeout), verify=kw.get("verify", self.verify))
    def request(self, method, url, **kw):
        kw = self._prepare_kw(dict(kw))
        full_url = self._full_url(url)
        if self.transport is not None and type(self.transport).handle_request is not _HttpxHTTPTransport.handle_request:
            req = self.build_request(method, url, **kw)
            return self.transport.handle_request(req)
        return _http_request(method, full_url, **kw)
    def get(self, url, **kw): return self.request("GET", url, **kw)
    def post(self, url, **kw): return self.request("POST", url, **kw)
    def put(self, url, **kw): return self.request("PUT", url, **kw)
    def patch(self, url, **kw): return self.request("PATCH", url, **kw)
    def delete(self, url, **kw): return self.request("DELETE", url, **kw)
    def head(self, url, **kw): return self.request("HEAD", url, **kw)
    def options(self, url, **kw): return self.request("OPTIONS", url, **kw)
    def mount(self, *args, **kw): return None
    def close(self): self.is_closed = True
    def __enter__(self): return self
    def __exit__(self, *args): self.close(); return False
_requests_mod.Session = _Session

_requests_exceptions_mod = _types.ModuleType("requests.exceptions")
_requests_exceptions_mod.RequestException = Exception
_requests_exceptions_mod.HTTPError = RuntimeError
_requests_exceptions_mod.Timeout = TimeoutError
_requests_exceptions_mod.ConnectTimeout = TimeoutError
_requests_exceptions_mod.ReadTimeout = TimeoutError
_requests_exceptions_mod.ConnectionError = ConnectionError
_requests_exceptions_mod.TooManyRedirects = RuntimeError
_requests_exceptions_mod.ChunkedEncodingError = RuntimeError
_requests_exceptions_mod.InvalidURL = ValueError
_requests_exceptions_mod.SSLError = RuntimeError
_requests_exceptions_mod.ProxyError = ConnectionError
_requests_exceptions_mod.JSONDecodeError = ValueError
_requests_mod.exceptions = _requests_exceptions_mod

class _HTTPAdapter:
    def __init__(self, *args, **kwargs):
        pass
_requests_adapters_mod = _types.ModuleType("requests.adapters")
_requests_adapters_mod.HTTPAdapter = _HTTPAdapter
_requests_mod.adapters = _requests_adapters_mod

class _HTTPBasicAuth:
    def __init__(self, username, password):
        self.username = username
        self.password = password
_requests_auth_mod = _types.ModuleType("requests.auth")
_requests_auth_mod.HTTPBasicAuth = _HTTPBasicAuth
_requests_auth_mod.AuthBase = object
_requests_mod.auth = _requests_auth_mod

_requests_structures_mod = _types.ModuleType("requests.structures")
_requests_structures_mod.CaseInsensitiveDict = _HttpxHeaders
_requests_mod.structures = _requests_structures_mod

_requests_models_mod = _types.ModuleType("requests.models")
_requests_models_mod.Response = _HttpResponse
_requests_models_mod.Request = _HttpxRequest
_requests_mod.models = _requests_models_mod

_requests_utils_mod = _types.ModuleType("requests.utils")
_requests_utils_mod.quote = urllib.parse.quote
_requests_utils_mod.unquote = urllib.parse.unquote
_requests_utils_mod.default_headers = lambda: {"User-Agent": "Arahint-OpenWebUI-Sandbox/1.0"}
_requests_utils_mod.dict_from_cookiejar = lambda cj: dict(cj) if isinstance(cj, dict) else {}
_requests_mod.utils = _requests_utils_mod

# --- Full httpx shim (AsyncClient, Client, AsyncHTTPTransport, HTTPTransport, URL, Headers, exceptions) ---
class _HttpxError(Exception): pass
class _HttpxRequestError(_HttpxError):
    def __init__(self, message="", *, request=None):
        super().__init__(message)
        self.request = request
class _HttpxTransportError(_HttpxRequestError): pass
class _HttpxTimeoutException(_HttpxTransportError): pass
class _HttpxConnectTimeout(_HttpxTimeoutException): pass
class _HttpxReadTimeout(_HttpxTimeoutException): pass
class _HttpxWriteTimeout(_HttpxTimeoutException): pass
class _HttpxPoolTimeout(_HttpxTimeoutException): pass
class _HttpxNetworkError(_HttpxTransportError): pass
class _HttpxConnectError(_HttpxNetworkError): pass
class _HttpxReadError(_HttpxNetworkError): pass
class _HttpxWriteError(_HttpxNetworkError): pass
class _HttpxCloseError(_HttpxNetworkError): pass
class _HttpxProxyError(_HttpxTransportError): pass
class _HttpxUnsupportedProtocol(_HttpxTransportError): pass
class _HttpxProtocolError(_HttpxTransportError): pass
class _HttpxLocalProtocolError(_HttpxProtocolError): pass
class _HttpxRemoteProtocolError(_HttpxProtocolError): pass
class _HttpxDecodingError(_HttpxRequestError): pass
class _HttpxTooManyRedirects(_HttpxRequestError): pass
class _HttpxHTTPStatusError(_HttpxError):
    def __init__(self, message="", *, request=None, response=None):
        super().__init__(message)
        self.request = request
        self.response = response

class _HttpxTimeout:
    def __init__(self, timeout=8.0, *, connect=None, read=None, write=None, pool=None):
        self.connect = connect if connect is not None else timeout
        self.read = read if read is not None else timeout
        self.write = write if write is not None else timeout
        self.pool = pool if pool is not None else timeout
        nums = [float(x) for x in (timeout, connect, read, write, pool) if isinstance(x, (int, float))]
        self.total = max(nums) if nums else 8.0

class _HttpxLimits:
    def __init__(self, max_connections=100, max_keepalive_connections=20, keepalive_expiry=5.0, **kwargs):
        self.max_connections = max_connections
        self.max_keepalive_connections = max_keepalive_connections
        self.keepalive_expiry = keepalive_expiry

class _HttpxBaseTransport:
    def handle_request(self, request):
        raise NotImplementedError
    def close(self):
        return None
    def __enter__(self):
        return self
    def __exit__(self, *args):
        self.close()
        return False

class _HttpxAsyncBaseTransport:
    async def handle_async_request(self, request):
        raise NotImplementedError
    async def aclose(self):
        return None
    async def __aenter__(self):
        return self
    async def __aexit__(self, *args):
        await self.aclose()
        return False

class _HttpxHTTPTransport(_HttpxBaseTransport):
    def __init__(self, verify=True, cert=None, http1=True, http2=False, limits=None, trust_env=True, proxy=None, uds=None, local_address=None, retries=0, **kwargs):
        self.verify = verify
        self.cert = cert
        self.http1 = http1
        self.http2 = http2
        self.limits = limits
        self.proxy = proxy
        self.local_address = local_address
        self.retries = int(retries or 0)
    def handle_request(self, request):
        return _http_request(
            request.method,
            str(request.url),
            headers=dict(request.headers),
            data=request.content or None,
            timeout=request.extensions.get("timeout", 8.0),
            verify=self.verify,
        )

class _HttpxAsyncHTTPTransport(_HttpxAsyncBaseTransport):
    def __init__(self, verify=True, cert=None, http1=True, http2=False, limits=None, trust_env=True, proxy=None, uds=None, local_address=None, retries=0, **kwargs):
        self.verify = verify
        self.cert = cert
        self.http1 = http1
        self.http2 = http2
        self.limits = limits
        self.proxy = proxy
        self.local_address = local_address
        self.retries = int(retries or 0)
    async def handle_async_request(self, request):
        return await asyncio.to_thread(
            _http_request,
            request.method,
            str(request.url),
            headers=dict(request.headers),
            data=request.content or None,
            timeout=request.extensions.get("timeout", 8.0),
            verify=self.verify,
        )

class _HttpxCodes:
    OK = 200
    CREATED = 201
    ACCEPTED = 202
    NO_CONTENT = 204
    BAD_REQUEST = 400
    UNAUTHORIZED = 401
    FORBIDDEN = 403
    NOT_FOUND = 404
    TOO_MANY_REQUESTS = 429
    INTERNAL_SERVER_ERROR = 500
    BAD_GATEWAY = 502
    SERVICE_UNAVAILABLE = 503
    @staticmethod
    def is_success(value): return 200 <= int(value) <= 299
    @staticmethod
    def is_redirect(value): return 300 <= int(value) <= 399
    @staticmethod
    def is_client_error(value): return 400 <= int(value) <= 499
    @staticmethod
    def is_server_error(value): return 500 <= int(value) <= 599
    @staticmethod
    def is_error(value): return 400 <= int(value) <= 599

class _AsyncClient(_Session):
    async def send(self, request, **kw):
        if self.transport is not None and type(self.transport).handle_async_request is not _HttpxAsyncHTTPTransport.handle_async_request:
            return await self.transport.handle_async_request(request)
        return await asyncio.to_thread(
            _http_request,
            request.method,
            str(request.url),
            headers=dict(request.headers),
            data=request.content or None,
            timeout=kw.get("timeout", self.timeout),
            verify=kw.get("verify", getattr(self.transport, "verify", self.verify)),
        )
    async def request(self, method, url, **kw):
        kw = self._prepare_kw(dict(kw))
        full_url = self._full_url(url)
        if self.transport is not None and type(self.transport).handle_async_request is not _HttpxAsyncHTTPTransport.handle_async_request:
            req = self.build_request(method, url, **kw)
            return await self.transport.handle_async_request(req)
        return await asyncio.to_thread(_http_request, method, full_url, **kw)
    async def get(self, url, **kw): return await self.request("GET", url, **kw)
    async def post(self, url, **kw): return await self.request("POST", url, **kw)
    async def put(self, url, **kw): return await self.request("PUT", url, **kw)
    async def patch(self, url, **kw): return await self.request("PATCH", url, **kw)
    async def delete(self, url, **kw): return await self.request("DELETE", url, **kw)
    async def head(self, url, **kw): return await self.request("HEAD", url, **kw)
    async def options(self, url, **kw): return await self.request("OPTIONS", url, **kw)
    async def aclose(self): self.is_closed = True
    async def __aenter__(self): return self
    async def __aexit__(self, *args): await self.aclose(); return False

_httpx_mod = _types.ModuleType("httpx")
_httpx_mod.__version__ = "0.27.2"
_httpx_mod.get = _requests_mod.get
_httpx_mod.post = _requests_mod.post
_httpx_mod.put = _requests_mod.put
_httpx_mod.patch = _requests_mod.patch
_httpx_mod.delete = _requests_mod.delete
_httpx_mod.head = _requests_mod.head
_httpx_mod.options = _requests_mod.options
_httpx_mod.request = _http_request
_httpx_mod.Client = _Session
_httpx_mod.AsyncClient = _AsyncClient
_httpx_mod.Response = _HttpResponse
_httpx_mod.Request = _HttpxRequest
_httpx_mod.URL = _HttpxURL
_httpx_mod.Headers = _HttpxHeaders
_httpx_mod.Cookies = dict
_httpx_mod.QueryParams = dict
_httpx_mod.Timeout = _HttpxTimeout
_httpx_mod.Limits = _HttpxLimits
_httpx_mod.BaseTransport = _HttpxBaseTransport
_httpx_mod.AsyncBaseTransport = _HttpxAsyncBaseTransport
_httpx_mod.HTTPTransport = _HttpxHTTPTransport
_httpx_mod.AsyncHTTPTransport = _HttpxAsyncHTTPTransport
_httpx_mod.Proxy = lambda url, **kw: str(url)
_httpx_mod.Auth = object
_httpx_mod.BasicAuth = _HTTPBasicAuth
_httpx_mod.codes = _HttpxCodes
_httpx_mod.HTTPError = _HttpxError
_httpx_mod.RequestError = _HttpxRequestError
_httpx_mod.TransportError = _HttpxTransportError
_httpx_mod.TimeoutException = _HttpxTimeoutException
_httpx_mod.ConnectTimeout = _HttpxConnectTimeout
_httpx_mod.ReadTimeout = _HttpxReadTimeout
_httpx_mod.WriteTimeout = _HttpxWriteTimeout
_httpx_mod.PoolTimeout = _HttpxPoolTimeout
_httpx_mod.NetworkError = _HttpxNetworkError
_httpx_mod.ConnectError = _HttpxConnectError
_httpx_mod.ReadError = _HttpxReadError
_httpx_mod.WriteError = _HttpxWriteError
_httpx_mod.CloseError = _HttpxCloseError
_httpx_mod.ProxyError = _HttpxProxyError
_httpx_mod.UnsupportedProtocol = _HttpxUnsupportedProtocol
_httpx_mod.ProtocolError = _HttpxProtocolError
_httpx_mod.LocalProtocolError = _HttpxLocalProtocolError
_httpx_mod.RemoteProtocolError = _HttpxRemoteProtocolError
_httpx_mod.DecodingError = _HttpxDecodingError
_httpx_mod.TooManyRedirects = _HttpxTooManyRedirects
_httpx_mod.HTTPStatusError = _HttpxHTTPStatusError
_httpx_mod.InvalidURL = ValueError
_httpx_mod.CookieConflict = ValueError
_httpx_mod.StreamError = RuntimeError

# SSRF-safe curl_cffi & cloudscraper shims
_curl_cffi_req_exc_mod = _types.ModuleType("curl_cffi.requests.exceptions")
_curl_cffi_req_exc_mod.RequestsError = Exception
_curl_cffi_req_exc_mod.HTTPError = RuntimeError
_curl_cffi_req_exc_mod.Timeout = TimeoutError
_curl_cffi_req_exc_mod.ConnectionError = ConnectionError
_curl_cffi_req_mod = _types.ModuleType("curl_cffi.requests")
_curl_cffi_req_mod.get = _requests_mod.get
_curl_cffi_req_mod.post = _requests_mod.post
_curl_cffi_req_mod.put = _requests_mod.put
_curl_cffi_req_mod.delete = _requests_mod.delete
_curl_cffi_req_mod.head = _requests_mod.head
_curl_cffi_req_mod.request = _http_request
_curl_cffi_req_mod.Session = _Session
_curl_cffi_req_mod.AsyncSession = _AsyncClient
_curl_cffi_req_mod.Response = _HttpResponse
_curl_cffi_req_mod.exceptions = _curl_cffi_req_exc_mod
_curl_cffi_mod = _types.ModuleType("curl_cffi")
_curl_cffi_mod.requests = _curl_cffi_req_mod
_curl_cffi_mod.CurlError = Exception

_cloudscraper_mod = _types.ModuleType("cloudscraper")
_cloudscraper_mod.create_scraper = lambda *args, **kwargs: _Session()
_cloudscraper_mod.CloudScraper = _Session

# SSRF-safe aiohttp shim
class _AiohttpResponse:
    def __init__(self, sync_resp):
        self._resp = sync_resp
        self.status = sync_resp.status_code
        self.status_code = sync_resp.status_code
        self.headers = sync_resp.headers
        self.url = sync_resp.url
        self.ok = sync_resp.ok
        self.reason = sync_resp.reason
    async def json(self, content_type=None, **kwargs):
        return self._resp.json()
    async def text(self, encoding="utf-8", errors="replace"):
        return self._resp.content.decode(encoding or "utf-8", errors=errors)
    async def read(self):
        return self._resp.content
    def raise_for_status(self):
        self._resp.raise_for_status()
    async def release(self):
        return None
    async def __aenter__(self):
        return self
    async def __aexit__(self, *args):
        return False

class _AiohttpRequestContextManager:
    def __init__(self, session, method, url, kwargs):
        self._session = session
        self._method = method
        self._url = url
        self._kwargs = kwargs
        self._resp = None
    async def _run(self):
        merged = dict(self._session.headers)
        if self._kwargs.get("headers"):
            merged.update(self._kwargs["headers"])
        kw = dict(self._kwargs)
        kw["headers"] = merged
        if "timeout" not in kw and self._session.timeout is not None:
            kw["timeout"] = self._session.timeout
        kw.pop("ssl", None)
        sync_resp = await asyncio.to_thread(_http_request, self._method, self._url, **kw)
        self._resp = _AiohttpResponse(sync_resp)
        return self._resp
    def __await__(self):
        return self._run().__await__()
    async def __aenter__(self):
        return await self._run()
    async def __aexit__(self, *args):
        return False

class _AiohttpClientTimeout:
    def __init__(self, total=10.0, connect=None, sock_connect=None, sock_read=None):
        self.total = total if total is not None else (sock_read or connect or 10.0)

class _AiohttpTCPConnector:
    def __init__(self, **kwargs):
        pass
    async def close(self):
        return None

class _AiohttpClientSession:
    def __init__(self, base_url="", headers=None, timeout=None, connector=None, **kwargs):
        self.base_url = str(base_url or "").rstrip("/")
        self.headers = dict(headers) if headers else {}
        self.timeout = timeout
        self.closed = False
    def _full_url(self, url):
        s = str(url)
        if self.base_url and s.startswith("/"):
            return f"{self.base_url}{s}"
        return s
    def request(self, method, url, **kwargs):
        return _AiohttpRequestContextManager(self, method, self._full_url(url), kwargs)
    def get(self, url, **kwargs): return self.request("GET", url, **kwargs)
    def post(self, url, **kwargs): return self.request("POST", url, **kwargs)
    def put(self, url, **kwargs): return self.request("PUT", url, **kwargs)
    def patch(self, url, **kwargs): return self.request("PATCH", url, **kwargs)
    def delete(self, url, **kwargs): return self.request("DELETE", url, **kwargs)
    def head(self, url, **kwargs): return self.request("HEAD", url, **kwargs)
    async def close(self):
        self.closed = True
    async def __aenter__(self):
        return self
    async def __aexit__(self, *args):
        await self.close()
        return False

_aiohttp_mod = _types.ModuleType("aiohttp")
_aiohttp_mod.ClientSession = _AiohttpClientSession
_aiohttp_mod.ClientTimeout = _AiohttpClientTimeout
_aiohttp_mod.TCPConnector = _AiohttpTCPConnector
_aiohttp_mod.ClientResponse = _AiohttpResponse
_aiohttp_mod.ClientError = Exception
_aiohttp_mod.ClientResponseError = RuntimeError
_aiohttp_mod.ClientConnectorError = ConnectionError
_aiohttp_mod.ClientPayloadError = RuntimeError
_aiohttp_mod.ContentTypeError = ValueError
_aiohttp_mod.InvalidURL = ValueError
_aiohttp_mod.ClientOSError = OSError
_aiohttp_mod.ClientSSLError = RuntimeError
_aiohttp_mod.ServerTimeoutError = TimeoutError
_aiohttp_mod.CookieJar = dict
_aiohttp_mod.DummyCookieJar = dict
_aiohttp_mod.FormData = dict

# --- urllib3 fallback shim (when real urllib3 isn't installed) ---
if "urllib3" not in _OPTIONAL_LIBS:
    class _Urllib3Retry:
        def __init__(self, *args, **kwargs):
            pass
    class _Urllib3PoolManager:
        def __init__(self, *args, **kwargs):
            pass
        def request(self, method, url, fields=None, headers=None, body=None, timeout=8.0, **kw):
            return _http_request(method, url, params=fields, headers=headers, data=body, timeout=timeout)
    _urllib3_exceptions = _types.ModuleType("urllib3.exceptions")
    _urllib3_exceptions.InsecureRequestWarning = UserWarning
    _urllib3_util_retry = _types.ModuleType("urllib3.util.retry")
    _urllib3_util_retry.Retry = _Urllib3Retry
    _urllib3_util = _types.ModuleType("urllib3.util")
    _urllib3_util.retry = _urllib3_util_retry
    _urllib3_mod = _types.ModuleType("urllib3")
    _urllib3_mod.PoolManager = _Urllib3PoolManager
    _urllib3_mod.disable_warnings = lambda *a, **kw: None
    _urllib3_mod.exceptions = _urllib3_exceptions
    _urllib3_mod.util = _urllib3_util
    _urllib3_mod.Retry = _Urllib3Retry
    _OPTIONAL_LIBS["urllib3"] = _urllib3_mod
    _OPTIONAL_LIBS["urllib3.exceptions"] = _urllib3_exceptions
    _OPTIONAL_LIBS["urllib3.util"] = _urllib3_util
    _OPTIONAL_LIBS["urllib3.util.retry"] = _urllib3_util_retry

# --- FastAPI & Starlette response/dependency shims ---
class _FastapiResponse:
    def __init__(self, content="", status_code=200, headers=None, media_type=None, **kwargs):
        self.content = content
        self.body = content.encode("utf-8") if isinstance(content, str) else (content if isinstance(content, bytes) else json.dumps(content, default=str).encode("utf-8"))
        self.status_code = int(status_code or 200)
        self.headers = dict(headers) if headers else {}
        self.media_type = media_type or "text/plain"

    def __str__(self):
        return self.content if isinstance(self.content, str) else self.body.decode("utf-8", errors="replace")

class _HTMLResponse(_FastapiResponse):
    def __init__(self, content="", status_code=200, headers=None, media_type="text/html", **kwargs):
        super().__init__(content=content, status_code=status_code, headers=headers, media_type=media_type or "text/html", **kwargs)

class _JSONResponse(_FastapiResponse):
    def __init__(self, content=None, status_code=200, headers=None, media_type="application/json", **kwargs):
        super().__init__(content=content, status_code=status_code, headers=headers, media_type=media_type or "application/json", **kwargs)

class _PlainTextResponse(_FastapiResponse):
    def __init__(self, content="", status_code=200, headers=None, media_type="text/plain", **kwargs):
        super().__init__(content=content, status_code=status_code, headers=headers, media_type=media_type or "text/plain", **kwargs)

class _RedirectResponse(_FastapiResponse):
    def __init__(self, url="", status_code=307, headers=None, **kwargs):
        hdrs = dict(headers) if headers else {}
        hdrs["Location"] = str(url)
        super().__init__(content="", status_code=status_code, headers=hdrs, media_type="text/plain", **kwargs)

class _StreamingResponse(_FastapiResponse):
    def __init__(self, content=None, status_code=200, headers=None, media_type="application/octet-stream", **kwargs):
        text_val = ""
        if isinstance(content, (str, bytes)):
            text_val = content
        elif content is not None:
            try:
                text_val = "".join(str(x) for x in content)
            except Exception:
                text_val = str(content)
        super().__init__(content=text_val, status_code=status_code, headers=headers, media_type=media_type, **kwargs)

class _HTTPException(Exception):
    def __init__(self, status_code=400, detail="Error", headers=None):
        super().__init__(str(detail))
        self.status_code = status_code
        self.detail = detail
        self.headers = headers

class _FastAPIApp:
    def __init__(self, *args, **kwargs):
        pass
    def _noop_route(self, *args, **kwargs):
        return lambda fn: fn
    get = post = put = delete = patch = middleware = on_event = _noop_route

_starlette_responses_mod = _types.ModuleType("starlette.responses")
_starlette_responses_mod.Response = _FastapiResponse
_starlette_responses_mod.HTMLResponse = _HTMLResponse
_starlette_responses_mod.JSONResponse = _JSONResponse
_starlette_responses_mod.PlainTextResponse = _PlainTextResponse
_starlette_responses_mod.RedirectResponse = _RedirectResponse
_starlette_responses_mod.StreamingResponse = _StreamingResponse

_starlette_status_mod = _types.ModuleType("starlette.status")
for _code, _cname in [
    (200, "HTTP_200_OK"), (201, "HTTP_201_CREATED"), (204, "HTTP_204_NO_CONTENT"),
    (302, "HTTP_302_FOUND"), (307, "HTTP_307_TEMPORARY_REDIRECT"),
    (400, "HTTP_400_BAD_REQUEST"), (401, "HTTP_401_UNAUTHORIZED"),
    (403, "HTTP_403_FORBIDDEN"), (404, "HTTP_404_NOT_FOUND"),
    (422, "HTTP_422_UNPROCESSABLE_ENTITY"), (429, "HTTP_429_TOO_MANY_REQUESTS"),
    (500, "HTTP_500_INTERNAL_SERVER_ERROR"), (502, "HTTP_502_BAD_GATEWAY"), (503, "HTTP_503_SERVICE_UNAVAILABLE"),
]:
    setattr(_starlette_status_mod, _cname, _code)

_starlette_mod = _types.ModuleType("starlette")
_starlette_mod.responses = _starlette_responses_mod
_starlette_mod.status = _starlette_status_mod

_fastapi_responses_mod = _types.ModuleType("fastapi.responses")
_fastapi_responses_mod.Response = _FastapiResponse
_fastapi_responses_mod.HTMLResponse = _HTMLResponse
_fastapi_responses_mod.JSONResponse = _JSONResponse
_fastapi_responses_mod.PlainTextResponse = _PlainTextResponse
_fastapi_responses_mod.RedirectResponse = _RedirectResponse
_fastapi_responses_mod.StreamingResponse = _StreamingResponse

_fastapi_encoders_mod = _types.ModuleType("fastapi.encoders")
_fastapi_encoders_mod.jsonable_encoder = lambda obj, **kw: json.loads(json.dumps(obj, default=lambda o: o.model_dump() if hasattr(o, "model_dump") else str(o)))

_fastapi_mod = _types.ModuleType("fastapi")
_fastapi_mod.FastAPI = _FastAPIApp
_fastapi_mod.APIRouter = _FastAPIApp
_fastapi_mod.Request = object
_fastapi_mod.Response = _FastapiResponse
_fastapi_mod.HTTPException = _HTTPException
_fastapi_mod.Query = lambda default=None, **kw: default
_fastapi_mod.Body = lambda default=None, **kw: default
_fastapi_mod.Header = lambda default=None, **kw: default
_fastapi_mod.Cookie = lambda default=None, **kw: default
_fastapi_mod.Form = lambda default=None, **kw: default
_fastapi_mod.File = lambda default=None, **kw: default
_fastapi_mod.UploadFile = object
_fastapi_mod.Depends = lambda dep=None: dep
_fastapi_mod.BackgroundTasks = object
_fastapi_mod.status = _starlette_status_mod
_fastapi_mod.responses = _fastapi_responses_mod
_fastapi_mod.encoders = _fastapi_encoders_mod

# --- OpenWebUI internal helper shim ---
_owui_misc_mod = _types.ModuleType("open_webui.utils.misc")
def _get_last_user_message(messages):
    if not isinstance(messages, list):
        return None
    for m in reversed(messages):
        if isinstance(m, dict) and m.get("role") == "user":
            c = m.get("content", "")
            return c if isinstance(c, str) else json.dumps(c)
    return None
_owui_misc_mod.get_last_user_message = _get_last_user_message
_owui_misc_mod.get_messages_content = lambda msgs: "\\n".join(str(m.get("content", "")) for m in (msgs or []) if isinstance(m, dict))
_owui_utils_mod = _types.ModuleType("open_webui.utils")
_owui_utils_mod.misc = _owui_misc_mod
_owui_env_mod = _types.ModuleType("open_webui.env")
_owui_env_mod.SRC_LOG_LEVELS = {"MAIN": "INFO", "MODELS": "INFO", "TOOLS": "INFO"}
_owui_mod = _types.ModuleType("open_webui")
_owui_mod.env = _owui_env_mod
_owui_mod.utils = _owui_utils_mod

# --- SSRF-safe dnspython fallback shim (when real dnspython isn't installed) ---
if "dns" not in _OPTIONAL_LIBS:
    _dns_exception_mod = _types.ModuleType("dns.exception")
    class _DNSException(Exception): pass
    class _NXDOMAIN(_DNSException): pass
    class _Timeout(_DNSException): pass
    class _NoAnswer(_DNSException): pass
    class _NoNameservers(_DNSException): pass
    _dns_exception_mod.DNSException = _DNSException
    _dns_exception_mod.Timeout = _Timeout

    class _DnsAnswerItem:
        def __init__(self, addr):
            self.address = str(addr)
            self._txt = str(addr)
        def to_text(self):
            return self._txt
        def __str__(self):
            return self._txt

    class _DnsAnswer(list):
        def __init__(self, items, qname="", rdtype="A"):
            super().__init__(items)
            self.qname = qname
            self.rdtype = rdtype
            self.rrset = self

    class _DnsResolver:
        def __init__(self, configure=True):
            self.nameservers = ["1.1.1.1", "8.8.8.8"]
            self.timeout = 4.0
            self.lifetime = 6.0

        def resolve(self, qname, rdtype="A", **kwargs):
            host = str(qname).strip().rstrip(".")
            if not host or host in ("localhost", "0.0.0.0", "metadata.google.internal") or host.endswith(".localhost") or host.endswith(".local"):
                raise _NXDOMAIN(f"Blocked internal hostname '{host}'")
            rtype_str = str(rdtype).upper()
            ips = []
            try:
                doh_url = f"https://cloudflare-dns.com/dns-query?name={urllib.parse.quote(host)}&type={urllib.parse.quote(rtype_str)}"
                resp = _http_request("GET", doh_url, headers={"Accept": "application/dns-json"}, timeout=min(5.0, float(self.timeout or 4.0)))
                if resp.ok:
                    payload = resp.json()
                    for ans in payload.get("Answer", []) or []:
                        data = str(ans.get("data", "")).strip()
                        if data:
                            try:
                                ip_obj = ipaddress.ip_address(data)
                                if _is_blocked_ip(ip_obj):
                                    continue
                            except ValueError:
                                pass
                            ips.append(_DnsAnswerItem(data))
            except Exception:
                pass
            if not ips and rtype_str in ("A", "AAAA"):
                try:
                    family = _host_socket.AF_INET6 if rtype_str == "AAAA" else _host_socket.AF_INET
                    infos = _host_socket.getaddrinfo(host, None, family=family, proto=_host_socket.IPPROTO_TCP)
                    seen = set()
                    for info in infos:
                        addr = info[4][0].split("%")[0]
                        if addr in seen:
                            continue
                        try:
                            if _is_blocked_ip(ipaddress.ip_address(addr)):
                                continue
                        except ValueError:
                            continue
                        seen.add(addr)
                        ips.append(_DnsAnswerItem(addr))
                except Exception:
                    pass
            if not ips:
                raise _NoAnswer(f"No public {rtype_str} records found for '{host}'")
            return _DnsAnswer(ips, qname=host, rdtype=rtype_str)

        def query(self, qname, rdtype="A", **kwargs):
            return self.resolve(qname, rdtype=rdtype, **kwargs)

    _dns_resolver_mod = _types.ModuleType("dns.resolver")
    _dns_resolver_mod.Resolver = _DnsResolver
    _dns_resolver_mod.NXDOMAIN = _NXDOMAIN
    _dns_resolver_mod.NoAnswer = _NoAnswer
    _dns_resolver_mod.NoNameservers = _NoNameservers
    _dns_resolver_mod.Timeout = _Timeout
    _dns_resolver_mod.resolve = lambda qname, rdtype="A", **kw: _DnsResolver().resolve(qname, rdtype=rdtype, **kw)
    _dns_resolver_mod.query = _dns_resolver_mod.resolve

    _dns_rdatatype_mod = _types.ModuleType("dns.rdatatype")
    _dns_rdatatype_mod.A = "A"
    _dns_rdatatype_mod.AAAA = "AAAA"
    _dns_rdatatype_mod.CNAME = "CNAME"
    _dns_rdatatype_mod.TXT = "TXT"

    _dns_mod = _types.ModuleType("dns")
    _dns_mod.resolver = _dns_resolver_mod
    _dns_mod.exception = _dns_exception_mod
    _dns_mod.rdatatype = _dns_rdatatype_mod

    _OPTIONAL_LIBS["dns"] = _dns_mod
    _OPTIONAL_LIBS["dns.resolver"] = _dns_resolver_mod
    _OPTIONAL_LIBS["dns.exception"] = _dns_exception_mod
    _OPTIONAL_LIBS["dns.rdatatype"] = _dns_rdatatype_mod

# --- Plotly shim (when real plotly isn't installed) ---
if "plotly" not in _OPTIONAL_LIBS:
    class _PlotlyTrace(dict):
        def __init__(self, trace_type, **kwargs):
            super().__init__(type=trace_type, **{k: v for k, v in kwargs.items() if v is not None})

    class _PlotlyFigure:
        def __init__(self, data=None, layout=None, **kwargs):
            if data is None:
                self.data = []
            elif isinstance(data, list):
                self.data = list(data)
            else:
                self.data = [data]
            self.layout = dict(layout) if isinstance(layout, dict) else {}
            if kwargs:
                self.layout.update(kwargs)

        def add_trace(self, trace, row=None, col=None, secondary_y=None):
            t = dict(trace) if isinstance(trace, dict) else {}
            if row is not None and row > 1:
                suffix = str(row)
                t.setdefault("xaxis", f"x{suffix}")
                t.setdefault("yaxis", f"y{suffix}")
            self.data.append(t)
            return self

        def add_hline(self, y, line_dash=None, line_color=None, annotation_text=None, row=None, col=None, **kwargs):
            shapes = self.layout.setdefault("shapes", [])
            yref = f"y{row}" if (row and row > 1) else "y"
            xref = f"x{row} domain" if (row and row > 1) else "paper"
            shapes.append({
                "type": "line", "xref": xref, "yref": yref,
                "x0": 0, "x1": 1, "y0": y, "y1": y,
                "line": {"color": line_color or "#888", "dash": line_dash or "dash", "width": kwargs.get("line_width", 1)},
            })
            if annotation_text:
                self.add_annotation(x=1, y=y, xref=xref, yref=yref, text=str(annotation_text), showarrow=False)
            return self

        def add_vline(self, x, line_dash=None, line_color=None, annotation_text=None, row=None, col=None, **kwargs):
            shapes = self.layout.setdefault("shapes", [])
            xref = f"x{row}" if (row and row > 1) else "x"
            yref = f"y{row} domain" if (row and row > 1) else "paper"
            shapes.append({
                "type": "line", "xref": xref, "yref": yref,
                "x0": x, "x1": x, "y0": 0, "y1": 1,
                "line": {"color": line_color or "#888", "dash": line_dash or "dash", "width": kwargs.get("line_width", 1)},
            })
            if annotation_text:
                self.add_annotation(x=x, y=1, xref=xref, yref=yref, text=str(annotation_text), showarrow=False)
            return self

        def add_hrect(self, y0, y1, fillcolor=None, opacity=0.2, line_width=0, row=None, col=None, **kwargs):
            shapes = self.layout.setdefault("shapes", [])
            yref = f"y{row}" if (row and row > 1) else "y"
            xref = f"x{row} domain" if (row and row > 1) else "paper"
            shapes.append({
                "type": "rect", "xref": xref, "yref": yref,
                "x0": 0, "x1": 1, "y0": y0, "y1": y1,
                "fillcolor": fillcolor or "rgba(100,149,237,0.2)", "opacity": opacity,
                "line": {"width": line_width},
            })
            return self

        def add_vrect(self, x0, x1, fillcolor=None, opacity=0.2, line_width=0, row=None, col=None, **kwargs):
            shapes = self.layout.setdefault("shapes", [])
            xref = f"x{row}" if (row and row > 1) else "x"
            yref = f"y{row} domain" if (row and row > 1) else "paper"
            shapes.append({
                "type": "rect", "xref": xref, "yref": yref,
                "x0": x0, "x1": x1, "y0": 0, "y1": 1,
                "fillcolor": fillcolor or "rgba(100,149,237,0.2)", "opacity": opacity,
                "line": {"width": line_width},
            })
            return self

        def add_shape(self, shape=None, **kwargs):
            s = dict(shape) if isinstance(shape, dict) else {}
            s.update(kwargs)
            self.layout.setdefault("shapes", []).append(s)
            return self

        def add_annotation(self, **kwargs):
            self.layout.setdefault("annotations", []).append(kwargs)
            return self

        def update_traces(self, patch=None, **kwargs):
            for t in self.data:
                if isinstance(t, dict):
                    if isinstance(patch, dict):
                        t.update(patch)
                    t.update(kwargs)
            return self

        def update_layout(self, dict1=None, **kwargs):
            if isinstance(dict1, dict):
                self.layout.update(dict1)
            self.layout.update(kwargs)
            return self

        def update_xaxes(self, row=None, col=None, **kwargs):
            key = f"xaxis{row}" if (row and row > 1) else "xaxis"
            self.layout.setdefault(key, {}).update(kwargs)
            return self

        def update_yaxes(self, row=None, col=None, **kwargs):
            key = f"yaxis{row}" if (row and row > 1) else "yaxis"
            self.layout.setdefault(key, {}).update(kwargs)
            return self

        def to_dict(self):
            return {"data": self.data, "layout": self.layout}

        def to_json(self, **kwargs):
            return json.dumps(self.to_dict(), default=str)

        def to_html(self, full_html=True, include_plotlyjs="cdn", div_id="plotly-chart", **kwargs):
            spec_json = self.to_json()
            div = f'<div id="{html.escape(str(div_id))}" style="width:100%;height:100%;"></div>'
            script = f'<script src="https://cdn.plot.ly/plotly-2.35.2.min.js"></script><script>Plotly.newPlot({json.dumps(str(div_id))}, ({spec_json}).data, ({spec_json}).layout, {{responsive:true}});</script>'
            if full_html:
                return f"<!DOCTYPE html><html><head><meta charset='utf-8'></head><body>{div}{script}</body></html>"
            return f"{div}{script}"

    _go_mod = _types.ModuleType("plotly.graph_objects")
    _go_mod.Figure = _PlotlyFigure
    _go_mod.Layout = lambda **kw: dict(kw)
    _go_mod.Candlestick = lambda **kw: _PlotlyTrace("candlestick", **kw)
    _go_mod.Ohlc = lambda **kw: _PlotlyTrace("ohlc", **kw)
    _go_mod.Scatter = lambda **kw: _PlotlyTrace("scatter", **kw)
    _go_mod.Bar = lambda **kw: _PlotlyTrace("bar", **kw)
    _go_mod.Histogram = lambda **kw: _PlotlyTrace("histogram", **kw)
    _go_mod.Heatmap = lambda **kw: _PlotlyTrace("heatmap", **kw)
    _go_mod.Indicator = lambda **kw: _PlotlyTrace("indicator", **kw)
    _go_mod.Pie = lambda **kw: _PlotlyTrace("pie", **kw)

    _subplots_mod = _types.ModuleType("plotly.subplots")
    def _make_subplots(rows=1, cols=1, shared_xaxes=False, row_heights=None, subplot_titles=None, **kwargs):
        fig = _PlotlyFigure()
        if rows > 1:
            fig.layout["grid"] = {"rows": rows, "columns": cols, "pattern": "independent"}
        return fig
    _subplots_mod.make_subplots = _make_subplots

    _pio_mod = _types.ModuleType("plotly.io")
    _pio_mod.to_html = lambda fig, **kw: fig.to_html(**kw) if hasattr(fig, "to_html") else ""
    _pio_mod.to_json = lambda fig, **kw: fig.to_json(**kw) if hasattr(fig, "to_json") else json.dumps(fig, default=str)

    _px_mod = _types.ModuleType("plotly.express")
    _px_mod.line = lambda data_frame=None, x=None, y=None, title=None, **kw: _PlotlyFigure(data=[_PlotlyTrace("scatter", mode="lines", x=x, y=y)], layout={"title": title} if title else {})
    _px_mod.bar = lambda data_frame=None, x=None, y=None, title=None, **kw: _PlotlyFigure(data=[_PlotlyTrace("bar", x=x, y=y)], layout={"title": title} if title else {})
    _px_mod.scatter = lambda data_frame=None, x=None, y=None, title=None, **kw: _PlotlyFigure(data=[_PlotlyTrace("scatter", mode="markers", x=x, y=y)], layout={"title": title} if title else {})

    _plotly_mod = _types.ModuleType("plotly")
    _plotly_mod.graph_objects = _go_mod
    _plotly_mod.subplots = _subplots_mod
    _plotly_mod.io = _pio_mod
    _plotly_mod.express = _px_mod

    _OPTIONAL_LIBS["plotly"] = _plotly_mod
    _OPTIONAL_LIBS["plotly.graph_objects"] = _go_mod
    _OPTIONAL_LIBS["plotly.subplots"] = _subplots_mod
    _OPTIONAL_LIBS["plotly.io"] = _pio_mod
    _OPTIONAL_LIBS["plotly.express"] = _px_mod

# --- Lightweight yfinance shim (when real yfinance isn't installed) ---
if "yfinance" not in _OPTIONAL_LIBS:
    class _YfTicker:
        def __init__(self, ticker):
            self.ticker = str(ticker).strip()
        def history(self, period="1mo", interval="1d", **kwargs):
            url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(self.ticker)}"
            resp = _http_request("GET", url, params={"range": period, "interval": interval}, timeout=8.0)
            resp.raise_for_status()
            payload = resp.json()
            res = (payload.get("chart", {}).get("result") or [None])[0]
            if not res:
                return [] if "pandas" not in _OPTIONAL_LIBS else _OPTIONAL_LIBS["pandas"].DataFrame()
            ts = res.get("timestamp") or []
            q = (res.get("indicators", {}).get("quote") or [{}])[0]
            rows = []
            for idx, t in enumerate(ts):
                rows.append({
                    "Date": datetime.datetime.fromtimestamp(t, tz=datetime.timezone.utc),
                    "Open": (q.get("open") or [None])[idx] if idx < len(q.get("open") or []) else None,
                    "High": (q.get("high") or [None])[idx] if idx < len(q.get("high") or []) else None,
                    "Low": (q.get("low") or [None])[idx] if idx < len(q.get("low") or []) else None,
                    "Close": (q.get("close") or [None])[idx] if idx < len(q.get("close") or []) else None,
                    "Volume": (q.get("volume") or [None])[idx] if idx < len(q.get("volume") or []) else None,
                })
            if "pandas" in _OPTIONAL_LIBS:
                df = _OPTIONAL_LIBS["pandas"].DataFrame(rows)
                if not df.empty:
                    df = df.set_index("Date")
                return df
            return rows
        @property
        def fast_info(self):
            return {"symbol": self.ticker}
        @property
        def info(self):
            return {"symbol": self.ticker}

    _yf_mod = _types.ModuleType("yfinance")
    _yf_mod.Ticker = _YfTicker
    _yf_mod.download = lambda tickers, period="1mo", interval="1d", **kw: _YfTicker(tickers.split()[0] if isinstance(tickers, str) else tickers[0]).history(period=period, interval=interval, **kw)
    _OPTIONAL_LIBS["yfinance"] = _yf_mod

# --- Lightweight shims for typing_extensions, tenacity, cachetools, tabulate, orjson, ujson, certifi, dotenv ---
if "typing_extensions" not in _OPTIONAL_LIBS:
    _te_mod = _types.ModuleType("typing_extensions")
    for _attr in ("TypedDict", "Literal", "Annotated", "Protocol", "runtime_checkable", "Final", "ClassVar", "ParamSpec", "TypeVar", "Concatenate", "Self", "NotRequired", "Required", "Unpack", "TypeAlias", "override"):
        if hasattr(typing, _attr):
            setattr(_te_mod, _attr, getattr(typing, _attr))
        else:
            setattr(_te_mod, _attr, typing.Any)
    _OPTIONAL_LIBS["typing_extensions"] = _te_mod

if "tenacity" not in _OPTIONAL_LIBS:
    _tenacity_mod = _types.ModuleType("tenacity")
    def _retry(stop=None, wait=None, retry=None, reraise=True, **kwargs):
        max_attempts = getattr(stop, "max_attempt_number", 3) if stop is not None else 3
        def deco(fn):
            if inspect.iscoroutinefunction(fn):
                @functools.wraps(fn)
                async def async_wrap(*a, **kw):
                    last_exc = None
                    for i in range(max_attempts):
                        try:
                            return await fn(*a, **kw)
                        except Exception as e:
                            last_exc = e
                            if i + 1 < max_attempts:
                                await asyncio.sleep(0.15)
                    raise last_exc
                return async_wrap
            @functools.wraps(fn)
            def sync_wrap(*a, **kw):
                last_exc = None
                for i in range(max_attempts):
                    try:
                        return fn(*a, **kw)
                    except Exception as e:
                        last_exc = e
                        if i + 1 < max_attempts:
                            time.sleep(0.15)
                raise last_exc
            return sync_wrap
        return deco
    class _StopAfterAttempt:
        def __init__(self, n): self.max_attempt_number = int(n)
    _tenacity_mod.retry = _retry
    _tenacity_mod.stop_after_attempt = _StopAfterAttempt
    _tenacity_mod.wait_exponential = lambda *a, **kw: None
    _tenacity_mod.wait_fixed = lambda *a, **kw: None
    _tenacity_mod.retry_if_exception_type = lambda *a, **kw: None
    _OPTIONAL_LIBS["tenacity"] = _tenacity_mod

if "cachetools" not in _OPTIONAL_LIBS:
    _cachetools_mod = _types.ModuleType("cachetools")
    class _TTLCache(dict):
        def __init__(self, maxsize=128, ttl=60, **kw):
            super().__init__()
            self.maxsize = maxsize
            self.ttl = ttl
    _cachetools_mod.TTLCache = _TTLCache
    _cachetools_mod.LRUCache = _TTLCache
    _cachetools_mod.cached = lambda cache, **kw: (lambda fn: fn)
    _OPTIONAL_LIBS["cachetools"] = _cachetools_mod

if "tabulate" not in _OPTIONAL_LIBS:
    _tabulate_mod = _types.ModuleType("tabulate")
    def _tabulate_fn(tabular_data, headers=(), tablefmt="pipe", **kwargs):
        rows = list(tabular_data or [])
        if not rows:
            return ""
        hdrs = list(headers) if headers else []
        if not hdrs and isinstance(rows[0], dict):
            hdrs = list(rows[0].keys())
            rows = [[r.get(k, "") for k in hdrs] for r in rows]
        lines = []
        if hdrs:
            lines.append("| " + " | ".join(str(h) for h in hdrs) + " |")
            lines.append("| " + " | ".join("---" for _ in hdrs) + " |")
        for r in rows:
            lines.append("| " + " | ".join(str(c) for c in r) + " |")
        return "\\n".join(lines)
    _tabulate_mod.tabulate = _tabulate_fn
    _OPTIONAL_LIBS["tabulate"] = _tabulate_mod

if "orjson" not in _OPTIONAL_LIBS:
    _orjson_mod = _types.ModuleType("orjson")
    _orjson_mod.loads = json.loads
    _orjson_mod.dumps = lambda obj, default=str, option=0: json.dumps(obj, default=default).encode("utf-8")
    _orjson_mod.OPT_INDENT_2 = 1
    _OPTIONAL_LIBS["orjson"] = _orjson_mod

if "ujson" not in _OPTIONAL_LIBS:
    _ujson_mod = _types.ModuleType("ujson")
    _ujson_mod.loads = json.loads
    _ujson_mod.dumps = lambda obj, **kw: json.dumps(obj, default=str)
    _OPTIONAL_LIBS["ujson"] = _ujson_mod

_certifi_mod = _types.ModuleType("certifi")
_certifi_mod.where = lambda: "/etc/ssl/certs/ca-certificates.crt"

_dotenv_mod = _types.ModuleType("dotenv")
_dotenv_mod.load_dotenv = lambda *a, **kw: False
_dotenv_mod.dotenv_values = lambda *a, **kw: {}

# --- Safe os / sys / pathlib / socket / platform shims ---
class _SafeOsPath:
    sep = "/"
    def join(self, a, *p): return "/".join([str(a).rstrip("/"), *[str(x).strip("/") for x in p]])
    def basename(self, p): return str(p).rsplit("/", 1)[-1]
    def dirname(self, p): return str(p).rsplit("/", 1)[0] if "/" in str(p) else ""
    def splitext(self, p):
        s = str(p)
        idx = s.rfind(".")
        return (s[:idx], s[idx:]) if idx > s.rfind("/") else (s, "")
    def exists(self, _p): return False
    def isfile(self, _p): return False
    def isdir(self, _p): return False

_safe_os_mod = _types.ModuleType("os")
_safe_os_mod.environ = {}
_safe_os_mod.getenv = lambda key, default=None: default
_safe_os_mod.path = _SafeOsPath()
_safe_os_mod.sep = "/"

_safe_sys_mod = _types.ModuleType("sys")
_safe_sys_mod.version = _host_sys.version
_safe_sys_mod.version_info = _host_sys.version_info
_safe_sys_mod.maxsize = _host_sys.maxsize
_safe_sys_mod.float_info = _host_sys.float_info
_safe_sys_mod.platform = "linux"
_safe_sys_mod.byteorder = _host_sys.byteorder

class _SafePath:
    def __init__(self, *parts):
        self._p = "/".join(str(x).rstrip("/") for x in parts if str(x)) or "."
    def __truediv__(self, other): return _SafePath(self._p, str(other))
    def __str__(self): return self._p
    @property
    def name(self): return self._p.rsplit("/", 1)[-1]
    @property
    def suffix(self):
        n = self.name
        i = n.rfind(".")
        return n[i:] if i != -1 else ""
    @property
    def stem(self):
        n = self.name
        i = n.rfind(".")
        return n[:i] if i != -1 else n
    def exists(self): return False
    def is_file(self): return False
    def is_dir(self): return False

_safe_pathlib_mod = _types.ModuleType("pathlib")
_safe_pathlib_mod.Path = _SafePath
_safe_pathlib_mod.PurePath = _SafePath
_safe_pathlib_mod.PurePosixPath = _SafePath

def _blocked_raw_socket(*args, **kwargs):
    raise PermissionError("Direct low-level socket creation is blocked in the sandbox; use requests/httpx/aiohttp.")

def _safe_getaddrinfo(host, port, *args, **kwargs):
    _validate_safe_outbound_url(f"https://{host}")
    return _host_socket.getaddrinfo(host, port, *args, **kwargs)

_safe_socket_mod = _types.ModuleType("socket")
_safe_socket_mod.gaierror = _host_socket.gaierror
_safe_socket_mod.herror = _host_socket.herror
_safe_socket_mod.timeout = _host_socket.timeout
_safe_socket_mod.error = _host_socket.error
_safe_socket_mod.AF_INET = _host_socket.AF_INET
_safe_socket_mod.AF_INET6 = _host_socket.AF_INET6
_safe_socket_mod.SOCK_STREAM = _host_socket.SOCK_STREAM
_safe_socket_mod.IPPROTO_TCP = _host_socket.IPPROTO_TCP
_safe_socket_mod.inet_aton = _host_socket.inet_aton
_safe_socket_mod.inet_ntoa = _host_socket.inet_ntoa
_safe_socket_mod.inet_pton = _host_socket.inet_pton
_safe_socket_mod.inet_ntop = _host_socket.inet_ntop
_safe_socket_mod.htons = _host_socket.htons
_safe_socket_mod.ntohs = _host_socket.ntohs
_safe_socket_mod.setdefaulttimeout = lambda *a, **kw: None
_safe_socket_mod.getdefaulttimeout = lambda: 8.0
_safe_socket_mod.getaddrinfo = _safe_getaddrinfo
_safe_socket_mod.socket = _blocked_raw_socket
_safe_socket_mod.create_connection = _blocked_raw_socket

_safe_platform_mod = _types.ModuleType("platform")
_safe_platform_mod.system = lambda: "Linux"
_safe_platform_mod.python_version = lambda: "3.11"
_safe_platform_mod.machine = lambda: "x86_64"

_safe_getpass_mod = _types.ModuleType("getpass")
_safe_getpass_mod.getuser = lambda: "sandbox"

# --- Safe urllib.request shim bound through SSRF validator ---
def _safe_urlopen(url_or_req, data=None, timeout=8):
    if isinstance(url_or_req, urllib.request.Request):
        _validate_safe_outbound_url(url_or_req.full_url)
        return urllib.request.urlopen(url_or_req, data=data, timeout=_normalize_timeout(timeout, 8.0))
    safe_u = _validate_safe_outbound_url(str(url_or_req))
    return urllib.request.urlopen(safe_u, data=data, timeout=_normalize_timeout(timeout, 8.0))

_safe_urllib_req_mod = _types.ModuleType("urllib.request")
_safe_urllib_req_mod.Request = urllib.request.Request
_safe_urllib_req_mod.urlopen = _safe_urlopen
_safe_urllib_mod = _types.ModuleType("urllib")
_safe_urllib_mod.parse = urllib.parse
_safe_urllib_mod.error = urllib.error
_safe_urllib_mod.request = _safe_urllib_req_mod
_safe_urllib_mod.robotparser = urllib.robotparser

_xml_etree_mod = _types.ModuleType("xml.etree")
_xml_etree_mod.ElementTree = _et
_xml_dom_pkg = _types.ModuleType("xml.dom")
_xml_dom_pkg.minidom = _xml_dom_minidom
_xml_mod = _types.ModuleType("xml")
_xml_mod.etree = _xml_etree_mod
_xml_mod.dom = _xml_dom_pkg

_concurrent_mod = _types.ModuleType("concurrent")
_concurrent_mod.futures = _concurrent_futures

_SAFE_MODULES = {
    "__future__": __future__,
    "math": math,
    "cmath": cmath,
    "statistics": statistics,
    "numbers": numbers,
    "json": json,
    "re": re,
    "datetime": datetime,
    "calendar": calendar,
    "decimal": decimal,
    "fractions": fractions,
    "collections": collections,
    "collections.abc": collections.abc,
    "itertools": itertools,
    "functools": functools,
    "operator": operator,
    "string": string,
    "textwrap": textwrap,
    "difflib": difflib,
    "unicodedata": unicodedata,
    "codecs": codecs,
    "struct": struct,
    "hashlib": hashlib,
    "hmac": hmac,
    "base64": base64,
    "binascii": binascii,
    "secrets": secrets,
    "time": time,
    "uuid": uuid,
    "random": random,
    "csv": csv,
    "io": io,
    "html": html,
    "html.entities": _html_entities,
    "html.parser": _html_parser,
    "email": _email,
    "email.utils": _email_utils,
    "email.mime": _email_mime,
    "email.mime.text": _email_mime_text,
    "email.mime.multipart": _email_mime_multipart,
    "copy": copy,
    "traceback": traceback,
    "warnings": warnings,
    "logging": logging,
    "dataclasses": dataclasses,
    "enum": enum,
    "abc": abc,
    "contextlib": contextlib,
    "contextvars": contextvars,
    "bisect": bisect,
    "heapq": heapq,
    "queue": queue,
    "array": array,
    "pprint": pprint,
    "ssl": ssl,
    "zlib": zlib,
    "gzip": gzip,
    "bz2": bz2,
    "lzma": lzma,
    "weakref": weakref,
    "threading": threading,
    "graphlib": graphlib,
    "mimetypes": mimetypes,
    "ipaddress": ipaddress,
    "ast": ast,
    "configparser": configparser,
    "fnmatch": fnmatch,
    "shlex": shlex,
    "colorsys": colorsys,
    "errno": errno,
    "stat": stat,
    "concurrent": _concurrent_mod,
    "concurrent.futures": _concurrent_futures,
    "http": http,
    "http.client": http.client,
    "http.cookies": http.cookies,
    "http.cookiejar": http.cookiejar,
    "asyncio": asyncio,
    "typing": typing,
    "types": _types,
    "inspect": inspect,
    "urllib": _safe_urllib_mod,
    "urllib.parse": urllib.parse,
    "urllib.error": urllib.error,
    "urllib.request": _safe_urllib_req_mod,
    "urllib.robotparser": urllib.robotparser,
    "xml": _xml_mod,
    "xml.etree": _xml_etree_mod,
    "xml.etree.ElementTree": _et,
    "xml.dom": _xml_dom_pkg,
    "xml.dom.minidom": _xml_dom_minidom,
    "pydantic": _pydantic_mod,
    "pydantic.v1": _pydantic_v1_mod,
    "pydantic_settings": _pydantic_settings_mod,
    "fastapi": _fastapi_mod,
    "fastapi.responses": _fastapi_responses_mod,
    "fastapi.encoders": _fastapi_encoders_mod,
    "starlette": _starlette_mod,
    "starlette.responses": _starlette_responses_mod,
    "starlette.status": _starlette_status_mod,
    "open_webui": _owui_mod,
    "open_webui.env": _owui_env_mod,
    "open_webui.utils": _owui_utils_mod,
    "open_webui.utils.misc": _owui_misc_mod,
    "requests": _requests_mod,
    "requests.exceptions": _requests_exceptions_mod,
    "requests.adapters": _requests_adapters_mod,
    "requests.auth": _requests_auth_mod,
    "requests.structures": _requests_structures_mod,
    "requests.models": _requests_models_mod,
    "requests.utils": _requests_utils_mod,
    "httpx": _httpx_mod,
    "aiohttp": _aiohttp_mod,
    "curl_cffi": _curl_cffi_mod,
    "curl_cffi.requests": _curl_cffi_req_mod,
    "curl_cffi.requests.exceptions": _curl_cffi_req_exc_mod,
    "cloudscraper": _cloudscraper_mod,
    "certifi": _certifi_mod,
    "dotenv": _dotenv_mod,
    "os": _safe_os_mod,
    "sys": _safe_sys_mod,
    "pathlib": _safe_pathlib_mod,
    "socket": _safe_socket_mod,
    "platform": _safe_platform_mod,
    "getpass": _safe_getpass_mod,
}
if _zoneinfo is not None:
    _SAFE_MODULES["zoneinfo"] = _zoneinfo
if _tomllib is not None:
    _SAFE_MODULES["tomllib"] = _tomllib
for _opt_k, _opt_mod in _OPTIONAL_LIBS.items():
    _SAFE_MODULES[_opt_k] = _opt_mod

# Ensure shimmed modules can also be found if internal helpers look at sys.modules
for _shim_name, _shim_mod in _SAFE_MODULES.items():
    if _shim_name not in ("os", "sys", "socket", "pathlib"):
        _host_sys.modules.setdefault(_shim_name, _shim_mod)

# Low-level / FS / process / raw-socket modules strictly blocked in sandbox
_SANDBOX_BLOCKED_MODS = {
    "subprocess", "shutil", "ctypes", "_ctypes", "importlib", "pty", "tty", "termios",
    "fcntl", "resource", "signal", "multiprocessing", "builtins", "gc",
    "pickle", "_pickle", "marshal", "shelve", "dbm", "sqlite3", "posix", "nt",
    "pwd", "grp", "spwd", "crypt", "syslog", "mmap", "msvcrt", "winreg", "_thread",
    "socketserver", "http.server", "xmlrpc", "ftplib", "poplib", "imaplib", "smtplib",
    "nntplib", "telnetlib", "glob", "tempfile", "fileinput", "linecache", "pdb", "bdb",
    "trace", "faulthandler", "code", "codeop", "runpy", "pkgutil", "zipimport",
    "modulefinder", "py_compile", "compileall", "venv", "ensurepip", "pip",
    "sysconfig", "site", "distutils", "setuptools", "webbrowser", "tkinter", "turtle",
    "curses", "readline", "rlcompleter", "_io", "_socket", "asyncio.subprocess",
    "concurrent.futures.process",
}

def _is_blocked_module_name(mod_name):
    if not mod_name:
        return True
    if mod_name in _SANDBOX_BLOCKED_MODS:
        return True
    parts = mod_name.split(".")
    for i in range(1, len(parts) + 1):
        prefix = ".".join(parts[:i])
        if prefix in _SANDBOX_BLOCKED_MODS:
            return True
    if parts[0].startswith("_") and parts[0] != "__future__":
        return True
    return False

def _is_module_available(mod_name):
    if mod_name in _SAFE_MODULES:
        return True
    if _is_blocked_module_name(mod_name):
        return False
    root = mod_name.split(".")[0]
    if root in _SAFE_MODULES:
        return True
    try:
        if importlib.util.find_spec(mod_name) is not None:
            return True
    except Exception:
        pass
    return False

def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if name in _SAFE_MODULES:
        mod = _SAFE_MODULES[name]
        if fromlist:
            return mod
        root = name.split(".")[0]
        if "." in name and root in _SAFE_MODULES:
            return _SAFE_MODULES[root]
        return mod
    if _is_blocked_module_name(name):
        raise ImportError(f"Module '{name}' is not permitted in the isolated Python sandbox.")
    root = name.split(".")[0]
    try:
        leaf_mod = importlib.import_module(name)
        _SAFE_MODULES[name] = leaf_mod
        if "." in name:
            root_mod = _SAFE_MODULES.get(root) or importlib.import_module(root)
            _SAFE_MODULES[root] = root_mod
            return leaf_mod if fromlist else root_mod
        return leaf_mod
    except Exception:
        pass
    if root in _SAFE_MODULES and not fromlist:
        return _SAFE_MODULES[root]
    raise ImportError(f"Module '{name}' is not available in the isolated Python sandbox.")

def _safe_getattr(obj, name, *default):
    if isinstance(name, str) and name in (
        "__subclasses__", "__builtins__", "__bases__", "__mro__", "__globals__",
        "__code__", "__closure__", "__getattribute__",
        "f_globals", "f_locals", "f_builtins", "f_back",
        "gi_frame", "gi_code", "cr_frame", "cr_code", "ag_frame", "ag_code", "tb_frame",
    ):
        raise AttributeError(f"Access to restricted attribute '{name}' is blocked.")
    return getattr(obj, name, *default)

def _safe_setattr(obj, name, value):
    if isinstance(name, str) and name.startswith("__") and name.endswith("__"):
        raise AttributeError(f"Mutation of dunder attribute '{name}' is blocked.")
    return setattr(obj, name, value)

_SAFE_BUILTINS = {
    "abs": abs, "aiter": aiter, "all": all, "anext": anext, "any": any,
    "ascii": ascii, "bin": bin, "bool": bool, "bytearray": bytearray, "bytes": bytes,
    "callable": callable, "chr": chr, "classmethod": classmethod, "complex": complex,
    "dict": dict, "dir": dir, "divmod": divmod, "Ellipsis": Ellipsis,
    "enumerate": enumerate, "filter": filter, "float": float, "format": format,
    "frozenset": frozenset, "getattr": _safe_getattr, "hasattr": hasattr,
    "hash": hash, "hex": hex, "id": id, "int": int, "isinstance": isinstance,
    "issubclass": issubclass, "iter": iter, "len": len, "list": list,
    "map": map, "max": max, "min": min, "next": next, "NotImplemented": NotImplemented,
    "object": object, "oct": oct, "ord": ord, "pow": pow, "print": _safe_print,
    "property": property, "range": range, "repr": repr, "reversed": reversed,
    "round": round, "set": set, "setattr": _safe_setattr, "slice": slice,
    "sorted": sorted, "staticmethod": staticmethod, "str": str, "sum": sum,
    "super": super, "tuple": tuple, "type": type, "vars": vars, "zip": zip,
    "BaseException": BaseException, "Exception": Exception, "ArithmeticError": ArithmeticError,
    "AssertionError": AssertionError, "AttributeError": AttributeError, "BufferError": BufferError,
    "ConnectionError": ConnectionError, "EOFError": EOFError, "FloatingPointError": FloatingPointError,
    "GeneratorExit": GeneratorExit, "ImportError": ImportError, "ModuleNotFoundError": ModuleNotFoundError,
    "IndexError": IndexError, "KeyError": KeyError, "LookupError": LookupError,
    "NameError": NameError, "NotImplementedError": NotImplementedError, "OSError": OSError,
    "OverflowError": OverflowError, "PermissionError": PermissionError, "RuntimeError": RuntimeError,
    "StopAsyncIteration": StopAsyncIteration, "StopIteration": StopIteration, "SyntaxError": SyntaxError,
    "TimeoutError": TimeoutError, "TypeError": TypeError, "UnboundLocalError": UnboundLocalError,
    "UnicodeError": UnicodeError, "ValueError": ValueError, "ZeroDivisionError": ZeroDivisionError,
    "Warning": Warning, "UserWarning": UserWarning, "DeprecationWarning": DeprecationWarning,
    "FutureWarning": FutureWarning, "RuntimeWarning": RuntimeWarning,
    "__build_class__": __build_class__,
    "__import__": _safe_import,
}

def _prepare_sandbox_namespace(module_name):
    mod = _types.ModuleType(module_name)
    mod.__dict__["__builtins__"] = _SAFE_BUILTINS
    _host_sys.modules[module_name] = mod
    return mod.__dict__

def _record_embed_item(item):
    if len(_TOOL_EMBEDS) >= 6:
        return
    if isinstance(item, _FastapiResponse):
        raw = item.content if isinstance(item.content, str) else item.body.decode("utf-8", errors="replace")
        cleaned = _shrink_inline_plotly_html(raw)[:450000]
        if cleaned.strip():
            _TOOL_EMBEDS.append(cleaned)
    elif isinstance(item, str) and item.strip():
        cleaned = _shrink_inline_plotly_html(item)[:450000]
        _TOOL_EMBEDS.append(cleaned)

async def _capture_event_emitter(event=None):
    if not isinstance(event, dict):
        return None
    etype = str(event.get("type", "")).lower()
    data = event.get("data")
    if isinstance(data, dict):
        if etype in ("embeds", "embed", "html", "chart") or "embeds" in data:
            raw_embeds = data.get("embeds")
            if isinstance(raw_embeds, list):
                for item in raw_embeds:
                    _record_embed_item(item)
            elif raw_embeds is not None:
                _record_embed_item(raw_embeds)
            for key in ("embed", "html", "chart_html"):
                if data.get(key):
                    _record_embed_item(data.get(key))
        elif etype == "message":
            msg_content = data.get("content")
            if isinstance(msg_content, str):
                low = msg_content.lower()
                if any(tok in low for tok in ("<!doctype html", "<html", "plotly-graph-div", "plotly.newplot", "<svg", "data:image/")):
                    _record_embed_item(msg_content)
    return None

def _invoke_callable_openwebui(fn, kwargs_dict, extra_context=None):
    sig = inspect.signature(fn)
    call_kwargs = {}
    accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
    ctx = {
        "__user__": (extra_context or {}).get("user", {"id": "user", "name": "User", "role": "user"}),
        "__event_emitter__": _capture_event_emitter,
        "__event_call__": _capture_event_emitter,
        "__metadata__": (extra_context or {}).get("metadata", {}),
        "__request__": None,
        "__model__": (extra_context or {}).get("model", {}),
        "__files__": [],
    }
    for pname, param in sig.parameters.items():
        if pname in ctx:
            call_kwargs[pname] = ctx[pname]
        elif pname in kwargs_dict:
            call_kwargs[pname] = kwargs_dict[pname]
    if accepts_var_kw:
        for k, v in kwargs_dict.items():
            if k not in call_kwargs:
                call_kwargs[k] = v
    res = fn(**call_kwargs)
    if inspect.isawaitable(res):
        return asyncio.run(res)
    return res

def _serialize_tool_result(res):
    if isinstance(res, _FastapiResponse):
        text_body = res.content if isinstance(res.content, str) else res.body.decode("utf-8", errors="replace")
        text_body = _shrink_inline_plotly_html(text_body)
        out = {
            "_type": "html_response" if "html" in str(res.media_type).lower() else "http_response",
            "status_code": res.status_code,
            "media_type": res.media_type,
            "headers": res.headers,
            "html": text_body[:450000],
            "truncated": len(text_body) > 450000,
        }
        if _TOOL_EMBEDS:
            out["_embeds"] = list(_TOOL_EMBEDS)
        return out
    if hasattr(res, "to_html") and callable(getattr(res, "to_html", None)):
        try:
            fig_html = _shrink_inline_plotly_html(res.to_html(full_html=True, include_plotlyjs="cdn"))
            out = {
                "_type": "html_response",
                "status_code": 200,
                "media_type": "text/html",
                "headers": {"Content-Disposition": "inline"},
                "html": fig_html[:450000],
                "truncated": len(fig_html) > 450000,
            }
            if _TOOL_EMBEDS:
                out["_embeds"] = list(_TOOL_EMBEDS)
            return out
        except Exception:
            pass
    if isinstance(res, str):
        cleaned_str = _shrink_inline_plotly_html(res)
        if _TOOL_EMBEDS:
            return {
                "_type": "html_response",
                "status_code": 200,
                "media_type": "text/html",
                "headers": {"Content-Disposition": "inline"},
                "html": _TOOL_EMBEDS[0],
                "_embeds": list(_TOOL_EMBEDS),
                "message": cleaned_str[:20000],
            }
        return cleaned_str[:450000] if len(cleaned_str) > 450000 else cleaned_str
    if isinstance(res, dict) and _TOOL_EMBEDS:
        merged = dict(res)
        merged["_embeds"] = list(_TOOL_EMBEDS)
        return merged
    if res is None and _TOOL_EMBEDS:
        return {
            "_type": "html_response",
            "status_code": 200,
            "media_type": "text/html",
            "headers": {"Content-Disposition": "inline"},
            "html": _TOOL_EMBEDS[0],
            "_embeds": list(_TOOL_EMBEDS),
        }
    return res
`;
