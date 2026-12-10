/**
 * Shared Python 3 sandbox bootstrap with OpenWebUI-compatible shims:
 * - pydantic (BaseModel, Field, validator)
 * - requests / httpx / urllib.request (with strict SSRF IP/metadata blocking)
 * - safe os shim (os.environ={} empty, os.getenv reads Valves fallback, no host env/fs)
 * - safe stdlib allowlist + print capture + async def support
 */
export const PYTHON_OPENWEBUI_SHIM = `
import sys, json, inspect, asyncio, math, statistics, re, datetime, decimal, fractions
import collections, itertools, functools, string, textwrap, hashlib, base64
import time, uuid, random, csv, io, html, copy, traceback, ipaddress, socket
import urllib.parse, urllib.request, urllib.error, http.client
import xml.etree.ElementTree as _et
import typing
import types as _types

_TOOL_LOGS = []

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
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
            for info in infos:
                addr = info[4][0].split("%")[0]
                ip_obj = ipaddress.ip_address(addr)
                if _is_blocked_ip(ip_obj):
                    raise ValueError(f"Blocked internal IP resolution for '{host}'.")
        except socket.gaierror:
            pass
    return parsed.geturl()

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

    def model_dump(self):
        return {k: v for k, v in self.__dict__.items() if not k.startswith("_")}

    def dict(self):
        return self.model_dump()

    def model_dump_json(self):
        return json.dumps(self.model_dump(), default=str)

_pydantic_mod = _types.ModuleType("pydantic")
_pydantic_mod.BaseModel = _BaseModel
_pydantic_mod.Field = _pydantic_field
_pydantic_mod.validator = lambda *a, **kw: (lambda fn: fn)
_pydantic_mod.field_validator = lambda *a, **kw: (lambda fn: fn)
_pydantic_mod.ConfigDict = lambda **kw: kw

class _HttpResponse:
    def __init__(self, status_code, headers, body_bytes, url):
        self.status_code = status_code
        self.headers = dict(headers)
        self.content = body_bytes
        self.text = body_bytes.decode("utf-8", errors="replace")
        self.url = url
        self.ok = 200 <= status_code < 400

    def json(self):
        return json.loads(self.text)

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError(f"HTTP {self.status_code} error for {self.url}: {self.text[:240]}")

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

def _http_request(method, url, params=None, headers=None, json_body=None, data=None, timeout=8, **kwargs):
    safe_url = _validate_safe_outbound_url(url)
    if params:
        parsed = urllib.parse.urlparse(safe_url)
        existing_qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        for k, v in dict(params).items():
            if v is not None:
                existing_qs[str(k)] = [str(v)]
        new_query = urllib.parse.urlencode(existing_qs, doseq=True)
        safe_url = urllib.parse.urlunparse(parsed._replace(query=new_query))
    req_headers = {"User-Agent": "Arahint-OpenWebUI-Sandbox/1.0"}
    if headers:
        req_headers.update({str(k): str(v) for k, v in dict(headers).items()})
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
    effective_timeout = min(10.0, max(1.0, float(timeout or 8)))
    try:
        with urllib.request.urlopen(req, timeout=effective_timeout) as resp:
            raw = resp.read(2 * 1024 * 1024)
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
_requests_mod.RequestException = Exception
_requests_mod.HTTPError = RuntimeError
class _Session:
    def __init__(self):
        self.headers = {}
    def request(self, method, url, **kw):
        merged = dict(self.headers)
        if kw.get("headers"):
            merged.update(kw["headers"])
        kw["headers"] = merged
        return _http_request(method, url, **kw)
    def get(self, url, **kw): return self.request("GET", url, **kw)
    def post(self, url, **kw): return self.request("POST", url, **kw)
    def __enter__(self): return self
    def __exit__(self, *args): return False
_requests_mod.Session = _Session

_httpx_mod = _types.ModuleType("httpx")
_httpx_mod.get = _requests_mod.get
_httpx_mod.post = _requests_mod.post
_httpx_mod.request = _http_request
_httpx_mod.Client = _Session
class _AsyncClient(_Session):
    async def get(self, url, **kw): return _requests_mod.get(url, **kw)
    async def post(self, url, **kw): return _requests_mod.post(url, **kw)
    async def request(self, method, url, **kw): return _http_request(method, url, **kw)
    async def __aenter__(self): return self
    async def __aexit__(self, *args): return False
_httpx_mod.AsyncClient = _AsyncClient

# Safe os shim: never exposes host env secrets or filesystem
_safe_os_mod = _types.ModuleType("os")
_safe_os_mod.environ = {}
_safe_os_mod.getenv = lambda key, default=None: default
_safe_os_mod.path = urllib.parse

# Safe urllib.request shim bound through SSRF validator
def _safe_urlopen(url_or_req, data=None, timeout=8):
    if isinstance(url_or_req, urllib.request.Request):
        _validate_safe_outbound_url(url_or_req.full_url)
        return urllib.request.urlopen(url_or_req, data=data, timeout=min(10.0, float(timeout or 8)))
    safe_u = _validate_safe_outbound_url(str(url_or_req))
    return urllib.request.urlopen(safe_u, data=data, timeout=min(10.0, float(timeout or 8)))

_safe_urllib_req_mod = _types.ModuleType("urllib.request")
_safe_urllib_req_mod.Request = urllib.request.Request
_safe_urllib_req_mod.urlopen = _safe_urlopen
_safe_urllib_mod = _types.ModuleType("urllib")
_safe_urllib_mod.parse = urllib.parse
_safe_urllib_mod.error = urllib.error
_safe_urllib_mod.request = _safe_urllib_req_mod

_xml_etree_mod = _types.ModuleType("xml.etree")
_xml_etree_mod.ElementTree = _et
_xml_mod = _types.ModuleType("xml")
_xml_mod.etree = _xml_etree_mod

_SAFE_MODULES = {
    "math": math,
    "statistics": statistics,
    "json": json,
    "re": re,
    "datetime": datetime,
    "decimal": decimal,
    "fractions": fractions,
    "collections": collections,
    "itertools": itertools,
    "functools": functools,
    "string": string,
    "textwrap": textwrap,
    "hashlib": hashlib,
    "base64": base64,
    "time": time,
    "uuid": uuid,
    "random": random,
    "csv": csv,
    "io": io,
    "html": html,
    "copy": copy,
    "asyncio": asyncio,
    "typing": typing,
    "inspect": inspect,
    "urllib": _safe_urllib_mod,
    "urllib.parse": urllib.parse,
    "urllib.error": urllib.error,
    "urllib.request": _safe_urllib_req_mod,
    "xml": _xml_mod,
    "xml.etree": _xml_etree_mod,
    "xml.etree.ElementTree": _et,
    "pydantic": _pydantic_mod,
    "requests": _requests_mod,
    "httpx": _httpx_mod,
    "os": _safe_os_mod,
}

def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if name in _SAFE_MODULES:
        mod = _SAFE_MODULES[name]
        if fromlist:
            return mod
        root = name.split(".")[0]
        if "." in name and root in _SAFE_MODULES:
            return _SAFE_MODULES[root]
        return mod
    root = name.split(".")[0]
    if root in _SAFE_MODULES and not fromlist:
        return _SAFE_MODULES[root]
    raise ImportError(f"Module '{name}' is not available in the isolated Python sandbox.")

def _safe_getattr(obj, name, *default):
    if isinstance(name, str) and name.startswith("__") and name.endswith("__"):
        raise AttributeError(f"Access to dunder attribute '{name}' is blocked.")
    return getattr(obj, name, *default)

def _safe_setattr(obj, name, value):
    if isinstance(name, str) and name.startswith("__") and name.endswith("__"):
        raise AttributeError(f"Mutation of dunder attribute '{name}' is blocked.")
    return setattr(obj, name, value)

_SAFE_BUILTINS = {
    "abs": abs, "all": all, "any": any, "ascii": ascii, "bin": bin, "bool": bool,
    "bytearray": bytearray, "bytes": bytes, "callable": callable, "chr": chr,
    "classmethod": classmethod, "complex": complex, "dict": dict, "divmod": divmod,
    "enumerate": enumerate, "filter": filter, "float": float, "format": format,
    "frozenset": frozenset, "getattr": _safe_getattr, "hasattr": hasattr,
    "hash": hash, "hex": hex, "int": int, "isinstance": isinstance,
    "issubclass": issubclass, "iter": iter, "len": len, "list": list,
    "map": map, "max": max, "min": min, "next": next, "object": object,
    "oct": oct, "ord": ord, "pow": pow, "print": _safe_print,
    "property": property, "range": range, "repr": repr, "reversed": reversed,
    "round": round, "set": set, "setattr": _safe_setattr, "slice": slice,
    "sorted": sorted, "staticmethod": staticmethod, "str": str, "sum": sum,
    "super": super, "tuple": tuple, "type": type, "zip": zip,
    "Exception": Exception, "ValueError": ValueError, "TypeError": TypeError,
    "KeyError": KeyError, "IndexError": IndexError, "AttributeError": AttributeError,
    "RuntimeError": RuntimeError, "ZeroDivisionError": ZeroDivisionError,
    "ImportError": ImportError, "StopIteration": StopIteration,
    "__build_class__": __build_class__,
    "__import__": _safe_import,
}

async def _noop_event_emitter(event=None):
    return None

def _invoke_callable_openwebui(fn, kwargs_dict, extra_context=None):
    sig = inspect.signature(fn)
    call_kwargs = {}
    accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
    ctx = {
        "__user__": (extra_context or {}).get("user", {"id": "user", "name": "User", "role": "user"}),
        "__event_emitter__": _noop_event_emitter,
        "__event_call__": _noop_event_emitter,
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
`;
