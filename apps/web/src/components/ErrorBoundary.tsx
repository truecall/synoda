import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from './ui';

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Неизвестная ошибка интерфейса',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep diagnostics local; do not send page content anywhere.
    console.error('SYNODA UI error', error, info.componentStack);
  }

  componentDidUpdate(previousProps: ErrorBoundaryProps): void {
    if (this.state.hasError && previousProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, message: '' });
    }
  }

  private retry = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="page-error" role="alert">
        <div className="page-error__badge" aria-hidden="true">
          <AlertTriangle size={30} />
        </div>
        <div className="eyebrow">Что-то пошло не так</div>
        <h1 className="page-error__title">Экран споткнулся, данные — нет.</h1>
        <p className="page-error__text">
          Попробуйте восстановить страницу. Если ошибка повторится, перезагрузите приложение — сессия и
          сохранённые настройки останутся на месте.
        </p>
        {this.state.message && <code className="page-error__detail">{this.state.message}</code>}
        <div className="page-error__actions">
          <Button variant="primary" onClick={this.retry} leftIcon={<RotateCcw size={16} aria-hidden="true" />}>
            Попробовать снова
          </Button>
          <Button
            variant="secondary"
            onClick={() => window.location.reload()}
            leftIcon={<RefreshCw size={16} aria-hidden="true" />}
          >
            Перезагрузить
          </Button>
        </div>
      </div>
    );
  }
}
