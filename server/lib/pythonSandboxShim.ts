/**
 * Shared Python 3 sandbox bootstrap with OpenWebUI-compatible shims:
 * - __future__, warnings, logging, dataclasses, enum, abc, zoneinfo, concurrent.futures, etc.
 * - pydantic (BaseModel, Field, validator, field_validator, model_validator, ConfigDict)
 * - requests / httpx / aiohttp / urllib.request (with strict SSRF IP/metadata blocking)
 * - safe os shim (os.environ={} empty, os.getenv returns default, no host env/fs)
 * - safe stdlib allowlist + optional pre-installed numpy/pandas/bs4/dateutil/pytz + print capture + async def support
 */
export const PYTHON_OPENWEBUI_SHIM = `
import __future__, sys, json, inspect, asyncio, math, statistics, re, datetime, decimal, fractions
import collections, itertools, functools, string, textwrap, hashlib, hmac, base64
import time, uuid, random, csv, io, html, copy, traceback, ipaddress, socket
import warnings, logging, dataclasses, enum, abc, contextlib, bisect, heapq, queue, array, pprint
import secrets, ssl, zlib, gzip, bz2, lzma, numbers, operator, codecs, unicodedata, struct, calendar
import difflib, cmath, weakref, threading, graphlib, mimetypes
import html.parser as _html_parser
import email as _email
import email.utils as _email_utils
import concurrent.futures as _concurrent_futures
import urllib.parse, urllib.request, urllib.error, http, http.client
import xml.etree.ElementTree as _et
import typing
import types as _types

try:
    import zoneinfo as _zoneinfo
except Exception:
    _zoneinfo = None

_OPTIONAL_LIBS = {}
for _opt_name in ("numpy", "pandas", "bs4", "dateutil", "pytz"):
    try:
        _OPTIONAL_LIBS[_opt_name] = __import__(_opt_name)
    except Exception:
        pass
if "dateutil" in _OPTIONAL_LIBS:
    try:
        import dateutil.parser as _dateutil_parser
        import dateutil.tz as _dateutil_tz
        _OPTIONAL_LIBS["dateutil.parser"] = _dateutil_parser
        _OPTIONAL_LIBS["dateutil.tz"] = _dateutil_tz
    except Exception:
        pass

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
    return min(12.0, max(1.0, val))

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

def _http_request(method, url, params=None, headers=None, json_body=None, data=None, timeout=8, **kwargs):
    safe_url = _validate_safe_outbound_url(url)
    if params:
        parsed = urllib.parse.urlparse(safe_url)
        existing_qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        for k, v in dict(params).items():
            if v is not None:
                if isinstance(v, bool):
                    existing_qs[str(k)] = ["true" if v else "false"]
                else:
                    existing_qs[str(k)] = [str(v)]
        new_query = urllib.parse.urlencode(existing_qs, doseq=True)
        safe_url = urllib.parse.urlunparse(parsed._replace(query=new_query))
    req_headers = {"User-Agent": "Arahint-OpenWebUI-Sandbox/1.0"}
    if headers:
        req_headers.update({str(k): str(v) for k, v in dict(headers).items()})
    if "json" in kwargs and json_body is None:
        json_body = kwargs.get("json")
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
    try:
        with urllib.request.urlopen(req, timeout=effective_timeout) as resp:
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
_requests_mod.RequestException = Exception
_requests_mod.HTTPError = RuntimeError
_requests_mod.Timeout = TimeoutError
_requests_mod.ConnectionError = ConnectionError
class _Session:
    def __init__(self, headers=None, timeout=8, **kwargs):
        self.headers = dict(headers) if headers else {}
        self.timeout = timeout
        self.verify = True
        self.cookies = {}
    def request(self, method, url, **kw):
        merged = dict(self.headers)
        if kw.get("headers"):
            merged.update(kw["headers"])
        kw["headers"] = merged
        if "timeout" not in kw:
            kw["timeout"] = self.timeout
        return _http_request(method, url, **kw)
    def get(self, url, **kw): return self.request("GET", url, **kw)
    def post(self, url, **kw): return self.request("POST", url, **kw)
    def put(self, url, **kw): return self.request("PUT", url, **kw)
    def patch(self, url, **kw): return self.request("PATCH", url, **kw)
    def delete(self, url, **kw): return self.request("DELETE", url, **kw)
    def head(self, url, **kw): return self.request("HEAD", url, **kw)
    def mount(self, *args, **kw): return None
    def close(self): return None
    def __enter__(self): return self
    def __exit__(self, *args): return False
_requests_mod.Session = _Session

_httpx_mod = _types.ModuleType("httpx")
_httpx_mod.get = _requests_mod.get
_httpx_mod.post = _requests_mod.post
_httpx_mod.put = _requests_mod.put
_httpx_mod.patch = _requests_mod.patch
_httpx_mod.delete = _requests_mod.delete
_httpx_mod.request = _http_request
_httpx_mod.Client = _Session
_httpx_mod.Response = _HttpResponse
_httpx_mod.HTTPError = Exception
_httpx_mod.RequestError = Exception
_httpx_mod.HTTPStatusError = RuntimeError
class _HttpxTimeout:
    def __init__(self, timeout=8.0, **kwargs):
        self.total = timeout
class _HttpxLimits:
    def __init__(self, **kwargs):
        pass
_httpx_mod.Timeout = _HttpxTimeout
_httpx_mod.Limits = _HttpxLimits
class _AsyncClient(_Session):
    async def request(self, method, url, **kw):
        return await asyncio.to_thread(_Session.request, self, method, url, **kw)
    async def get(self, url, **kw): return await self.request("GET", url, **kw)
    async def post(self, url, **kw): return await self.request("POST", url, **kw)
    async def put(self, url, **kw): return await self.request("PUT", url, **kw)
    async def patch(self, url, **kw): return await self.request("PATCH", url, **kw)
    async def delete(self, url, **kw): return await self.request("DELETE", url, **kw)
    async def aclose(self): return None
    async def __aenter__(self): return self
    async def __aexit__(self, *args): return False
_httpx_mod.AsyncClient = _AsyncClient

# SSRF-safe aiohttp shim supporting both "async with session.get(...) as resp" and "await session.get(...)"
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
_aiohttp_mod.ServerTimeoutError = TimeoutError

# Safe os shim: never exposes host env secrets or filesystem
class _SafeOsPath:
    sep = "/"
    def join(self, a, *p): return "/".join([str(a).rstrip("/"), *[str(x).strip("/") for x in p]])
    def basename(self, p): return str(p).rsplit("/", 1)[-1]
    def dirname(self, p): return str(p).rsplit("/", 1)[0] if "/" in str(p) else ""
    def exists(self, _p): return False
    def isfile(self, _p): return False
    def isdir(self, _p): return False

_safe_os_mod = _types.ModuleType("os")
_safe_os_mod.environ = {}
_safe_os_mod.getenv = lambda key, default=None: default
_safe_os_mod.path = _SafeOsPath()

# Safe urllib.request shim bound through SSRF validator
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

_xml_etree_mod = _types.ModuleType("xml.etree")
_xml_etree_mod.ElementTree = _et
_xml_mod = _types.ModuleType("xml")
_xml_mod.etree = _xml_etree_mod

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
    "secrets": secrets,
    "time": time,
    "uuid": uuid,
    "random": random,
    "csv": csv,
    "io": io,
    "html": html,
    "html.parser": _html_parser,
    "email": _email,
    "email.utils": _email_utils,
    "copy": copy,
    "traceback": traceback,
    "warnings": warnings,
    "logging": logging,
    "dataclasses": dataclasses,
    "enum": enum,
    "abc": abc,
    "contextlib": contextlib,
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
    "concurrent": _concurrent_mod,
    "concurrent.futures": _concurrent_futures,
    "http": http,
    "http.client": http.client,
    "asyncio": asyncio,
    "typing": typing,
    "types": _types,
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
    "aiohttp": _aiohttp_mod,
    "os": _safe_os_mod,
}
if _zoneinfo is not None:
    _SAFE_MODULES["zoneinfo"] = _zoneinfo
for _opt_k, _opt_mod in _OPTIONAL_LIBS.items():
    _SAFE_MODULES[_opt_k] = _opt_mod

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
    "OverflowError": OverflowError, "RuntimeError": RuntimeError, "StopAsyncIteration": StopAsyncIteration,
    "StopIteration": StopIteration, "SyntaxError": SyntaxError, "TimeoutError": TimeoutError,
    "TypeError": TypeError, "UnboundLocalError": UnboundLocalError, "UnicodeError": UnicodeError,
    "ValueError": ValueError, "ZeroDivisionError": ZeroDivisionError,
    "Warning": Warning, "UserWarning": UserWarning, "DeprecationWarning": DeprecationWarning,
    "FutureWarning": FutureWarning, "RuntimeWarning": RuntimeWarning,
    "__build_class__": __build_class__,
    "__import__": _safe_import,
}

def _prepare_sandbox_namespace(module_name):
    mod = _types.ModuleType(module_name)
    mod.__dict__["__builtins__"] = _SAFE_BUILTINS
    sys.modules[module_name] = mod
    return mod.__dict__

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
