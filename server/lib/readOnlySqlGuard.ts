/**
 * Airtight Read-Only SQL Guard & SQLite Path Confinement.
 * Ensures connected databases can NEVER be modified (no INSERT/UPDATE/DELETE/DDL/PRAGMA writes)
 * and prevents SQLite connectors from reading arbitrary host files or the app's auth database.
 */
import path from 'node:path';

export interface ReadOnlySqlCheckResult {
  allowed: boolean;
  sanitizedSql: string;
  reason?: string;
  blockedKeyword?: string;
}

const ALLOWED_LEADING_KEYWORDS = new Set(['SELECT', 'WITH', 'EXPLAIN', 'SHOW', 'DESCRIBE', 'DESC']);

const FORBIDDEN_WRITE_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'CREATE',
  'REPLACE',
  'MERGE',
  'UPSERT',
  'GRANT',
  'REVOKE',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'VACUUM',
  'ATTACH',
  'DETACH',
  'COPY',
  'CALL',
  'EXEC',
  'EXECUTE',
  'LOAD',
  'OUTFILE',
  'DUMPFILE',
  'LOCK',
  'UNLOCK',
  'REINDEX',
  'SET',
  'PREPARE',
  'DEALLOCATE',
  'DO',
  'HANDLER',
  'RENAME',
  'COMMENT',
  'ANALYZE',
  'IMPORT',
];

/**
 * Strips SQL comments and replaces single/double-quoted string literals with placeholders
 * so keyword scanning never misinterprets text values OR misses comment-smuggled writes.
 */
export function stripSqlCommentsAndLiterals(sql: string): string {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (!inSingle && !inDouble) {
      // Line comment --
      if (ch === '-' && next === '-') {
        while (i < sql.length && sql[i] !== '\n') i++;
        out += ' ';
        continue;
      }
      // Hash line comment # (MySQL)
      if (ch === '#') {
        while (i < sql.length && sql[i] !== '\n') i++;
        out += ' ';
        continue;
      }
      // Block comment /* ... */
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        i += 2;
        out += ' ';
        continue;
      }
      if (ch === "'") {
        inSingle = true;
        out += " '' ";
        i++;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
        out += ' "" ';
        i++;
        continue;
      }
      out += ch;
      i++;
    } else if (inSingle) {
      if (ch === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (ch === '\\' && next) {
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
      }
      i++;
    } else {
      if (ch === '"' && next === '"') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
      i++;
    }
  }

  return out;
}

/**
 * Validates that a SQL statement is strictly Read-Only and enforces a safe row limit.
 */
export function validateReadOnlySql(rawSql: string, maxRows = 200): ReadOnlySqlCheckResult {
  const trimmed = String(rawSql || '').trim();
  if (!trimmed) {
    return { allowed: false, sanitizedSql: '', reason: 'SQL query cannot be empty.' };
  }
  if (trimmed.length > 10_000) {
    return {
      allowed: false,
      sanitizedSql: '',
      reason: 'SQL query exceeds maximum allowed length (10,000 characters).',
    };
  }

  // Strip comments & string literals for structural analysis
  const stripped = stripSqlCommentsAndLiterals(trimmed).trim();
  // Allow optional single trailing semicolon, reject any embedded multi-statement semicolons
  const withoutTrailingSemi = stripped.replace(/;\s*$/, '');
  if (withoutTrailingSemi.includes(';')) {
    return {
      allowed: false,
      sanitizedSql: '',
      reason: 'Multiple SQL statements are prohibited in read-only mode.',
      blockedKeyword: ';',
    };
  }

  const tokens = withoutTrailingSemi
    .toUpperCase()
    .split(/[^A-Z0-9_]+/)
    .filter(Boolean);

  if (tokens.length === 0) {
    return { allowed: false, sanitizedSql: '', reason: 'No executable SQL tokens found.' };
  }

  const first = tokens[0];

  // Safe schema-only PRAGMA allowance for SQLite (strictly table_info / table_list)
  if (first === 'PRAGMA') {
    const allowedPragma = /^PRAGMA\s+(?:TABLE_INFO|TABLE_LIST)\s*\([^;]*\)\s*$/i.test(
      withoutTrailingSemi
    );
    if (!allowedPragma) {
      return {
        allowed: false,
        sanitizedSql: '',
        reason: 'Write/configuration PRAGMA statements are blocked in read-only mode.',
        blockedKeyword: 'PRAGMA',
      };
    }
    return {
      allowed: true,
      sanitizedSql: trimmed.replace(/;\s*$/, ''),
    };
  }

  if (!ALLOWED_LEADING_KEYWORDS.has(first)) {
    return {
      allowed: false,
      sanitizedSql: '',
      reason: `Write/DDL operation blocked: "${first}" is not permitted. Only read-only SELECT / WITH / EXPLAIN / SHOW queries are allowed.`,
      blockedKeyword: first,
    };
  }

  // Scan ALL tokens (including inside CTEs or subqueries) for any forbidden write/DDL keyword
  for (const tok of tokens) {
    if (FORBIDDEN_WRITE_KEYWORDS.includes(tok)) {
      return {
        allowed: false,
        sanitizedSql: '',
        reason: `Write/DDL operation blocked: keyword "${tok}" is strictly prohibited in read-only mode.`,
        blockedKeyword: tok,
      };
    }
  }

  // Block SELECT ... INTO (creates tables or writes files in Postgres/MySQL)
  if (/\bINTO\b/i.test(withoutTrailingSemi)) {
    return {
      allowed: false,
      sanitizedSql: '',
      reason: 'SELECT INTO is blocked in read-only mode.',
      blockedKeyword: 'INTO',
    };
  }

  // Block row-level write locks (FOR UPDATE / FOR SHARE)
  if (/\bFOR\s+(?:UPDATE|NO\s+KEY\s+UPDATE|SHARE)\b/i.test(withoutTrailingSemi)) {
    return {
      allowed: false,
      sanitizedSql: '',
      reason: 'Locking clauses (FOR UPDATE / FOR SHARE) are blocked in read-only mode.',
      blockedKeyword: 'FOR UPDATE',
    };
  }

  // Enforce safe row cap for SELECT / WITH queries lacking a LIMIT clause
  const cleanExecutable = trimmed.replace(/;\s*$/, '');
  const cappedLimit = Math.min(Math.max(1, Math.floor(maxRows)), 500);
  const hasLimit = /\bLIMIT\s+\d+/i.test(withoutTrailingSemi);
  const finalSql =
    (first === 'SELECT' || first === 'WITH') && !hasLimit
      ? `${cleanExecutable} LIMIT ${cappedLimit}`
      : cleanExecutable;

  return {
    allowed: true,
    sanitizedSql: finalSql,
  };
}

/**
 * Resolves and confines a SQLite file path so external connectors cannot escape allowed
 * directories or open the application's own internal auth/secrets database.
 */
export function resolveSafeSqlitePath(params: {
  rawPath: string;
  allowedBaseDirs: string[];
  forbiddenFilePaths: string[];
}): { ok: boolean; resolvedPath?: string; error?: string } {
  const input = String(params.rawPath || '').trim();
  if (!input) {
    return { ok: false, error: 'SQLite file path is required.' };
  }
  if (input.includes('\0')) {
    return { ok: false, error: 'Invalid SQLite file path.' };
  }

  const baseDir = path.resolve(params.allowedBaseDirs[0] || process.cwd());
  const resolved = path.isAbsolute(input) ? path.resolve(input) : path.resolve(baseDir, input);

  // Block reading the application's own internal database (contains password hashes & API keys)
  for (const forbidden of params.forbiddenFilePaths) {
    if (resolved === path.resolve(forbidden)) {
      return {
        ok: false,
        error: 'Access to the internal Arahint application database is forbidden.',
      };
    }
  }

  const withinAllowed = params.allowedBaseDirs.some((dir) => {
    const normDir = path.resolve(dir);
    return resolved === normDir || resolved.startsWith(normDir + path.sep);
  });

  if (!withinAllowed) {
    return {
      ok: false,
      error: `SQLite path must stay inside allowed data directory (${baseDir}). Configure ALLOWED_SQLITE_DIRS on the host server for additional directories.`,
    };
  }

  if (!/\.(?:sqlite|sqlite3|db)$/i.test(resolved)) {
    return {
      ok: false,
      error: 'SQLite data source file must end with .sqlite, .sqlite3, or .db.',
    };
  }

  return { ok: true, resolvedPath: resolved };
}
