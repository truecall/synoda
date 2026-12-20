from __future__ import annotations

import smtplib
import ssl
from email.message import EmailMessage
from email.utils import make_msgid
from typing import Any


class EmailSendError(Exception):
    def __init__(self, code: str, message: str, *, uncertain: bool) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.uncertain = uncertain


def send_email_smtp(
    *,
    config: dict[str, Any],
    credentials: dict[str, Any],
    to: list[str],
    subject: str,
    body: str,
) -> str:
    """Send one plain-text message using the SMTP settings of an IMAP integration.

    Raises EmailSendError. 'uncertain=True' means the message may have been accepted by the
    server (e.g. timeout after DATA started) and must not be retried blindly.
    """
    host = str(config.get("smtp_host") or "")
    from_address = str(config.get("from_address") or "")
    username = str(config.get("username") or "")
    password = str(credentials.get("smtp_password") or credentials.get("password") or "")
    if not host or not from_address or not username or not password:
        raise EmailSendError("SMTP_NOT_CONFIGURED", "Для отправки писем не настроен SMTP.", uncertain=False)
    if "\r" in subject or "\n" in subject:
        raise EmailSendError("INVALID_SUBJECT", "Тема письма содержит недопустимые символы.", uncertain=False)
    port = int(config.get("smtp_port") or (465 if config.get("smtp_security") == "ssl" else 587))
    security = str(config.get("smtp_security") or "ssl")
    domain = from_address.rsplit("@", 1)[-1] if "@" in from_address else "synoda.local"
    msg = EmailMessage()
    msg["From"] = from_address
    msg["To"] = ", ".join(to)
    msg["Subject"] = subject
    message_id = make_msgid(domain=domain)
    msg["Message-ID"] = message_id
    msg.set_content(body)

    conn: smtplib.SMTP | None = None
    send_started = False
    try:
        context = ssl.create_default_context()
        if security == "starttls":
            conn = smtplib.SMTP(host, port, timeout=20)
            conn.ehlo()
            conn.starttls(context=context)
            conn.ehlo()
        else:
            conn = smtplib.SMTP_SSL(host, port, timeout=20, context=context)
        try:
            conn.login(username, password)
        except smtplib.SMTPAuthenticationError as exc:
            raise EmailSendError(
                "SMTP_AUTH_FAILED",
                "SMTP-сервер отклонил логин или пароль приложения. Письмо не отправлено.",
                uncertain=False,
            ) from exc
        except smtplib.SMTPNotSupportedError as exc:
            raise EmailSendError(
                "SMTP_AUTH_UNSUPPORTED",
                "SMTP-сервер не поддерживает вход с указанными параметрами. Письмо не отправлено.",
                uncertain=False,
            ) from exc
        send_started = True
        refused = conn.send_message(msg, from_addr=from_address, to_addrs=to)
        if refused:
            raise EmailSendError(
                "SMTP_PARTIAL_REFUSED",
                "SMTP-сервер отклонил часть получателей. Статус отправки неизвестен — проверьте папку «Отправленные».",
                uncertain=True,
            )
        return message_id
    except EmailSendError:
        raise
    except smtplib.SMTPDataError as exc:
        raise EmailSendError(
            "SMTP_DATA_REJECTED", "SMTP-сервер отклонил содержимое письма. Письмо не отправлено.", uncertain=False
        ) from exc
    except smtplib.SMTPRecipientsRefused as exc:
        raise EmailSendError(
            "SMTP_RECIPIENTS_REFUSED", "SMTP-сервер отклонил всех получателей. Письмо не отправлено.", uncertain=False
        ) from exc
    except smtplib.SMTPServerDisconnected as exc:
        raise EmailSendError(
            "SMTP_DISCONNECTED",
            "SMTP-сервер разорвал соединение во время отправки. Статус неизвестен — проверьте «Отправленные».",
            uncertain=send_started,
        ) from exc
    except (smtplib.SMTPException, OSError, TimeoutError) as exc:
        if send_started:
            raise EmailSendError(
                "SMTP_UNCERTAIN",
                "Соединение прервалось во время отправки. Статус неизвестен — проверьте «Отправленные».",
                uncertain=True,
            ) from exc
        raise EmailSendError(
            "SMTP_CONNECT_FAILED", "Не удалось подключиться к SMTP-серверу. Письмо не отправлено.", uncertain=False
        ) from exc
    finally:
        if conn is not None:
            import contextlib

            with contextlib.suppress(Exception):
                conn.quit()
            with contextlib.suppress(Exception):
                conn.close()
