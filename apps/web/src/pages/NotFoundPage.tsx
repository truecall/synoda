import { Link } from 'react-router-dom';
import { ArrowLeft, Compass, Inbox } from 'lucide-react';
import { LogoMark } from '../components/Logo';

export default function NotFoundPage() {
  return (
    <div className="page not-found">
      <div className="not-found__art" aria-hidden="true">
        <span className="not-found__orbit" />
        <span className="not-found__orbit not-found__orbit--inner" />
        <span className="not-found__mark">
          <LogoMark size={74} />
        </span>
        <span className="not-found__star not-found__star--one" />
        <span className="not-found__star not-found__star--two" />
      </div>
      <div className="eyebrow not-found__eyebrow">404 · тихий тупик</div>
      <h1 className="not-found__title">Такой страницы здесь нет.</h1>
      <p className="not-found__text">
        Возможно, ссылка устарела или раздел переехал. Вернитесь на главную — там всегда видно, что происходит
        сейчас.
      </p>
      <div className="not-found__actions">
        <Link to="/" className="btn btn--primary btn--md">
          <ArrowLeft size={16} aria-hidden="true" />
          <span className="btn__label">На главную</span>
        </Link>
        <Link to="/inbox" className="btn btn--secondary btn--md">
          <Inbox size={16} aria-hidden="true" />
          <span className="btn__label">Открыть входящие</span>
        </Link>
      </div>
      <div className="not-found__hint">
        <Compass size={14} aria-hidden="true" />
        <span>Подсказка: все основные разделы доступны из бокового меню и нижней навигации.</span>
      </div>
    </div>
  );
}
