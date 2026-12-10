import React, { useEffect, useState } from 'react';
import { ArrowRight, Eye, EyeOff, KeyRound, Moon, ShieldCheck, Sun } from 'lucide-react';
import { api, setAuthToken } from '../services/api';
import type { PublicUser } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthScreenProps {
  needsSetup: boolean;
  requiresBootstrapPasscode: boolean;
  authStatusError?: string | null;
  onRetryAuthStatus?: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onAuthenticated: (user: PublicUser) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  needsSetup,
  requiresBootstrapPasscode,
  authStatusError,
  onRetryAuthStatus,
  theme,
  onToggleTheme,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'setup' | 'login'>(needsSetup ? 'setup' : 'login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [bootstrapPasscode, setBootstrapPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setMode(needsSetup ? 'setup' : 'login');
    if (!needsSetup) {
      api
        .getAuthStatus()
        .then((status) => {
          if (status.needsSetup) {
            setMode('setup');
          }
        })
        .catch(() => {});
    }
  }, [needsSetup]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'setup' && name.trim().length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      return;
    }
    if (!email.trim() || !email.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < (mode === 'login' ? 1 : 8)) {
      setError(
        mode === 'login'
          ? 'Please enter your password.'
          : 'Password must be at least 8 characters.'
      );
      return;
    }
    if (mode === 'setup' && password !== confirmPassword) {
      setError('Password and Confirm Password do not match.');
      return;
    }

    setSubmitting(true);
    try {
      let result: { token: string; user: PublicUser };
      if (mode === 'setup') {
        result = await api.setupAdmin({
          name: name.trim(),
          email: email.trim(),
          password,
          bootstrapPasscode: bootstrapPasscode.trim() || undefined,
        });
      } else {
        result = await api.login({ email: email.trim(), password });
      }
      setAuthToken(result.token);
      onAuthenticated(result.user);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      if (msg.toLowerCase().includes('no admin account') || msg.toLowerCase().includes('initial admin')) {
        setMode('setup');
      }
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-zinc-950 text-slate-900 dark:text-zinc-100">
      <header className="flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
        <div className="flex items-center gap-2.5">
          <img
            src="/icon.svg"
            alt="Arahint Intelligence (AI)"
            className="w-7 h-7 rounded-md"
          />
          <span className="font-display text-base font-bold tracking-tight whitespace-nowrap">
            Arahint Intelligence (AI)
          </span>
        </div>
        <div className="flex items-center gap-2">
          <PWAInstallButton compact />
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="p-2 rounded-lg border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <section className="lg:col-span-6 space-y-5">
            <p className="text-xs font-semibold tracking-tight text-blue-600 dark:text-blue-400">
              Arahint Intelligence (AI)
            </p>
            <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-slate-950 dark:text-zinc-50 leading-[1.08] [text-wrap:balance]">
              Intelligence, directed.
            </h1>
            <p className="font-display text-lg font-medium text-slate-700 dark:text-zinc-300 tracking-tight">
              Think deeper. Automate everything. Own it all.
            </p>
            <p className="text-sm leading-relaxed text-slate-600 dark:text-zinc-400 max-w-md">
              Every AI model, your team documents, safety controls, and visual workflow automation
              — unified in one workspace on your own server.
            </p>
            <dl className="grid grid-cols-2 gap-5 pt-4 border-t border-slate-200 dark:border-zinc-800 text-xs">
              <div>
                <dt className="font-semibold text-slate-900 dark:text-zinc-100">
                  Built for clarity.
                </dt>
                <dd className="mt-1 text-slate-600 dark:text-zinc-400 leading-relaxed">
                  Chat, document search, custom actions, and visual automation in one place.
                </dd>
              </div>
              <div>
                <dt className="font-semibold text-slate-900 dark:text-zinc-100">
                  Private by design.
                </dt>
                <dd className="mt-1 text-slate-600 dark:text-zinc-400 leading-relaxed">
                  Admin-managed models, sensitive data protection, usage limits, and an emergency pause switch.
                </dd>
              </div>
            </dl>
          </section>

          <section className="lg:col-span-6">
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 sm:p-8 shadow-sm">
              <div className="flex items-center justify-between gap-3 pb-5 border-b border-slate-100 dark:border-zinc-800">
                <div className="flex items-center gap-2">
                  {mode === 'setup' ? (
                    <ShieldCheck className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                  ) : (
                    <KeyRound className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                  )}
                  <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-zinc-100">
                    {mode === 'setup' ? 'Create Initial Admin Account' : 'Sign In'}
                  </h2>
                </div>
              </div>

              <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
                {authStatusError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-3"
                  >
                    <span>Server check failed: {authStatusError}</span>
                    {onRetryAuthStatus && (
                      <button
                        type="button"
                        onClick={onRetryAuthStatus}
                        className="shrink-0 underline font-semibold cursor-pointer"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                )}

                {mode === 'setup' && (
                  <div>
                    <label
                      htmlFor="auth-name"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                    >
                      Display Name
                    </label>
                    <input
                      id="auth-name"
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Alex Rivera"
                      autoComplete="name"
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/40 focus:border-blue-600"
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                  >
                    Email Address
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@company.local"
                    autoComplete="email"
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/40 focus:border-blue-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="auth-password"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={mode === 'login' ? 'Enter password' : 'Minimum 8 characters'}
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-3.5 pr-10 py-2.5 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/40 focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                {mode === 'setup' && (
                  <div>
                    <label
                      htmlFor="auth-confirm-password"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                    >
                      Confirm Password
                    </label>
                    <input
                      id="auth-confirm-password"
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      autoComplete="new-password"
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/40 focus:border-blue-600"
                    />
                  </div>
                )}

                {mode === 'setup' && requiresBootstrapPasscode && (
                  <div>
                    <label
                      htmlFor="auth-passcode"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5"
                    >
                      Host Admin Bootstrap Passcode
                    </label>
                    <input
                      id="auth-passcode"
                      type="password"
                      value={bootstrapPasscode}
                      onChange={(e) => setBootstrapPasscode(e.target.value)}
                      placeholder="Configured via ADMIN_BOOTSTRAP_PASSCODE"
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/40 focus:border-blue-600"
                    />
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:text-red-300"
                  >
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white py-2.5 px-4 text-sm font-medium transition-colors cursor-pointer"
                >
                  <span>
                    {submitting
                      ? 'Signing in...'
                      : mode === 'setup'
                        ? 'Create Admin Account & Launch'
                        : 'Sign In'}
                  </span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>

              <p className="mt-4 text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                {mode === 'setup'
                  ? 'Initial admin setup locks automatically once completed. Your password is encrypted and stored safely on your server.'
                  : 'Team accounts and access keys are managed by your workspace administrator.'}
              </p>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
};
