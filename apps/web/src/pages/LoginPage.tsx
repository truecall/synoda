import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Eye,
  EyeOff,
  Inbox,
  LockKeyhole,
  Mail,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { Logo } from '../components/Logo';
import { ThemeQuickToggle } from '../components/ThemeQuickToggle';
import { Button, FormError, cn } from '../components/ui';
import { api, getErrorMessage } from '../lib/api';
import type { LoginResponse, MeResponse } from '../lib/types';

/**
 * Split-screen login: editorial brand panel on the left, calm form on paper on
 * the right. Sessions are cookie-based; no tokens are written to localStorage.
 */
export default function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { updateCsrfToken } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const loginMutation = useMutation({
    mutationFn: (payload: { email: string; password: string }) =>
      api.post<LoginResponse>('/auth/login', payload, { skipAuthHandler: true }),
    onSuccess: (session) => {
      // Store CSRF in memory / query cache only — never in localStorage.
      updateCsrfToken(session.csrf_token);
      queryClient.setQueryData<MeResponse | null>(['me'], {
        user: session.user,
        workspaces: session.workspaces,
        settings: session.settings,
        csrf_token: session.csrf_token,
      });
      try {
        window.localStorage.setItem('synoda.theme', session.settings.theme);
      } catch {
        // The theme provider persists it again when storage is available.
      }
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      navigate('/', { replace: true });
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (loginMutation.isPending) return;
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      loginMutation.reset();
      return;
    }
    loginMutation.mutate({ email: cleanEmail, password });
  };

  return (
    <div className="login-page">
      <section className="login-brand" aria-label="О SYNODA">
        <span className="login-brand__glow login-brand__glow--one" aria-hidden="true" />
        <span className="login-brand__glow login-brand__glow--two" aria-hidden="true" />
        <span className="login-brand__orbit login-brand__orbit--one" aria-hidden="true" />
        <span className="login-brand__orbit login-brand__orbit--two" aria-hidden="true" />
        <span className="login-brand__grid" aria-hidden="true" />

        <div className="login-brand__top">
          <Logo size={40} showTagline />
        </div>

        <div className="login-brand__main">
          <div className="login-brand__eyebrow">
            <span className="login-brand__line" aria-hidden="true" />
            self-hosted · спокойный контроль
          </div>
          <h1 className="login-brand__title">
            Личный <em>командный</em> центр
          </h1>
          <p className="login-brand__lead">
            Почта, задачи, календарь и договорённости — в одном спокойном поле зрения. SYNODA замечает важное
            и предлагает следующий шаг, оставляя решение за вами.
          </p>

          <ul className="login-brand__features">
            <li>
              <span className="login-brand__feature-icon" aria-hidden="true">
                <Inbox size={18} />
              </span>
              <span>
                <strong>Один поток</strong>
                <span>Письма, встречи и задачи из разных источников — на одном экране.</span>
              </span>
            </li>
            <li>
              <span className="login-brand__feature-icon" aria-hidden="true">
                <Sparkles size={18} />
              </span>
              <span>
                <strong>Ассистент, который спрашивает</strong>
                <span>Черновики и действия — только после вашего явного подтверждения.</span>
              </span>
            </li>
            <li>
              <span className="login-brand__feature-icon" aria-hidden="true">
                <ShieldCheck size={18} />
              </span>
              <span>
                <strong>Данные под вашим контролем</strong>
                <span>Сессии, память и подключения живут на вашем сервере.</span>
              </span>
            </li>
          </ul>
        </div>

        <div className="login-brand__foot">
          <span>SYNODA · self-hosted</span>
          <span>Тихий контроль над важным</span>
        </div>
      </section>

      <section className="login-panel" aria-label="Вход в аккаунт">
        <div className="login-panel__bar">
          <span className="login-panel__mobile-logo">
            <Logo size={30} />
          </span>
          <ThemeQuickToggle className="login-panel__theme" />
        </div>

        <div className="login-panel__center">
          <div className="login-card">
            <div className="eyebrow">Вход в пространство</div>
            <h2 className="login-card__title">
              С возвращением<span className="login-card__dot">.</span>
            </h2>
            <p className="login-card__lead">
              Войдите, чтобы продолжить работу со своим потоком событий, задач и планов.
            </p>

            <form className="login-form" onSubmit={handleSubmit} noValidate>
              <label className="login-field">
                <span className="login-field__label">Email</span>
                <span className={cn('login-field__control', loginMutation.isError && 'has-error')}>
                  <Mail size={18} className="login-field__icon" aria-hidden="true" />
                  <input
                    type="email"
                    className="login-field__input"
                    value={email}
                    onChange={(event) => {
                      setEmail(event.target.value);
                      if (loginMutation.isError) loginMutation.reset();
                    }}
                    placeholder="name@example.com"
                    autoComplete="username"
                    inputMode="email"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-label="Email"
                    required
                    autoFocus
                  />
                </span>
              </label>

              <label className="login-field">
                <span className="login-field__label">Пароль</span>
                <span className={cn('login-field__control', loginMutation.isError && 'has-error')}>
                  <LockKeyhole size={18} className="login-field__icon" aria-hidden="true" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    className="login-field__input login-field__input--password"
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      if (loginMutation.isError) loginMutation.reset();
                    }}
                    placeholder="Ваш пароль"
                    autoComplete="current-password"
                    aria-label="Пароль"
                    required
                  />
                  <button
                    type="button"
                    className="login-field__toggle"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                    title={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                  </button>
                </span>
              </label>

              <FormError message={loginMutation.isError ? getErrorMessage(loginMutation.error) : null} />

              <Button
                variant="primary"
                size="lg"
                type="submit"
                block
                loading={loginMutation.isPending}
                className="login-submit"
              >
                {loginMutation.isPending ? 'Входим…' : 'Войти в SYNODA'}
              </Button>
            </form>

            <div className="login-card__security">
              <LockKeyhole size={15} aria-hidden="true" />
              <span>
                Сессия защищена HttpOnly-cookie и CSRF-токеном. Доступ выдаёт администратор пространства.
              </span>
            </div>
          </div>
        </div>

        <div className="login-panel__foot">
          <span>Данные не покидают ваш контур</span>
          <span>© {new Date().getFullYear()} SYNODA</span>
        </div>
      </section>
    </div>
  );
}
