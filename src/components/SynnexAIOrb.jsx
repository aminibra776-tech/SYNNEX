import { useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import './SynnexAIOrb.css';
import SynnexOrbGlassScene from './SynnexOrbGlassScene';

const STUDY_ACTIONS = [
  {
    label: 'Teach a lesson',
    prompt: 'Teach me [topic] from the foundations. Include learning objectives, a clear explanation, a worked example, a recap, and practice questions.',
  },
  {
    label: 'Quiz me',
    prompt: 'Quiz me on [topic] one question at a time. Wait for my answer, then mark it and explain anything I get wrong.',
  },
  {
    label: 'Explain simply',
    prompt: 'Explain [topic] in simple language first, then build up to the correct technical explanation with an example.',
  },
  {
    label: 'Exam practice',
    prompt: 'Create an exam-style practice test on [topic] with marks. Give me the questions first and wait for my attempt before showing a marking guide.',
  },
  {
    label: 'Revision notes',
    prompt: 'Create structured revision notes for [topic], including key definitions, processes, formulas where relevant, common mistakes, and a short recap.',
  },
  {
    label: 'Mark my answer',
    prompt: 'Mark my answer to this question: [paste the question and my answer]. Show what is correct, what is missing, and how I can improve it.',
  },
];

const WELCOME_MESSAGE = {
  role: 'assistant',
  content: "I'm SYNNEX AI. I can explain topics, work through problems, prepare revision questions, and help you understand class announcements, deadlines, discussions, and available resources. You can also attach a photo or supported file for analysis.",
};

export default function SynnexAIOrb({ classId }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([WELCOME_MESSAGE]);
  const [draft, setDraft] = useState('');
  const [attachment, setAttachment] = useState(null);
  const [attachmentError, setAttachmentError] = useState('');
  const [copiedMessage, setCopiedMessage] = useState(-1);
  const fileInputRef = useRef(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const transcriptRef = useRef(null);
  const latestAssistantRef = useRef(null);
  const dragRef = useRef(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    setMessages([WELCOME_MESSAGE]);
    setDraft('');
    setAttachment(null);
    setAttachmentError('');
    setError('');
  }, [classId]);

  useEffect(() => {
    const transcript = transcriptRef.current;
    if (transcript && latestAssistantRef.current) {
      const transcriptTop = transcript.getBoundingClientRect().top;
      const responseTop = latestAssistantRef.current.getBoundingClientRect().top;
      transcript.scrollTop += responseTop - transcriptTop;
    }
  }, [messages, sending, open]);

  function handlePointerDown(event) {
    if (event.button !== 0) return;
    const body = event.currentTarget.querySelector('.ai-orb-body');
    if (!body) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      rotationX: Number(body.dataset.rotationX || 0),
      rotationY: Number(body.dataset.rotationY || 0),
      lastDeltaX: 0,
      lastDeltaY: 0,
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handlePointerMove(event) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (Math.abs(deltaX) + Math.abs(deltaY) > 5) drag.moved = true;
    if (!drag.moved) return;

    const body = event.currentTarget.querySelector('.ai-orb-body');
    if (!body) return;
    const rotationX = ((drag.rotationX + deltaX * 0.7) % 360 + 360) % 360;
    const rotationY = ((drag.rotationY - deltaY * 0.7) % 360 + 360) % 360;
    const stepX = deltaX - drag.lastDeltaX;
    const stepY = deltaY - drag.lastDeltaY;
    drag.lastDeltaX = deltaX;
    drag.lastDeltaY = deltaY;
    const wobbleX = Math.max(-8, Math.min(8, stepY * -0.8));
    const wobbleY = Math.max(-8, Math.min(8, stepX * 0.8));
    body.dataset.rotationX = String(rotationX);
    body.dataset.rotationY = String(rotationY);
    body.style.setProperty('--orb-drag-rotate-x', `${rotationX}deg`);
    body.style.setProperty('--orb-drag-rotate-y', `${rotationY}deg`);
    body.style.setProperty('--orb-mark-wobble-x', `${wobbleX}deg`);
    body.style.setProperty('--orb-mark-wobble-y', `${wobbleY}deg`);
  }

  function handlePointerUp(event) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    suppressClickRef.current = drag.moved;
    const body = event.currentTarget.querySelector('.ai-orb-body');
    body?.style.setProperty('--orb-mark-wobble-x', '0deg');
    body?.style.setProperty('--orb-mark-wobble-y', '0deg');
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handlePointerCancel(event) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const body = event.currentTarget.querySelector('.ai-orb-body');
    body?.style.setProperty('--orb-mark-wobble-x', '0deg');
    body?.style.setProperty('--orb-mark-wobble-y', '0deg');
    dragRef.current = null;
    suppressClickRef.current = false;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleOrbClick(event) {
    if (suppressClickRef.current) {
      event.preventDefault();
      suppressClickRef.current = false;
      return;
    }
    setOpen((value) => !value);
  }

  async function copyResponse(text, index) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMessage(index);
      window.setTimeout(() => setCopiedMessage(-1), 1600);
    } catch {
      setError('Could not copy this response.');
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const content = draft.trim();
    if ((!content && !attachment) || sending || !classId) return;

    let attachmentPayload = null;
    if (attachment) {
      try {
        if (attachment.size > 5 * 1024 * 1024) throw new Error('Files must be 5 MB or smaller.');
        if (['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'].includes(attachment.type)) {
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('Could not read the selected file.'));
            reader.readAsDataURL(attachment);
          });
          attachmentPayload = { name: attachment.name, mimeType: attachment.type, data: String(dataUrl).split(',')[1] };
        } else if (['text/plain', 'text/markdown', 'text/csv'].includes(attachment.type) || /\.(txt|md|csv)$/i.test(attachment.name)) {
          const text = await attachment.text();
          if (text.length > 30000) throw new Error('Text files must contain 30,000 characters or fewer.');
          attachmentPayload = { name: attachment.name, mimeType: 'text/plain', text };
        } else {
          throw new Error('Supported files: images, PDF, TXT, Markdown and CSV.');
        }
      } catch (fileError) {
        setAttachmentError(fileError.message || 'Unable to read this file.');
        return;
      }
    }
    const messageContent = content || (attachment ? `Please analyse the attached file: ${attachment.name}` : '');
    const nextMessages = [...messages, { role: 'user', content: messageContent, attachments: attachmentPayload ? [attachmentPayload] : [] }];
    setMessages(nextMessages);
    setDraft('');
    setAttachment(null);
    setAttachmentError('');
    setError('');
    setSending(true);

    try {
      const conversation = nextMessages
        .filter((message) => message !== WELCOME_MESSAGE)
        .slice(-12)
        .map((message, index, recent) => ({
          role: message.role,
          content: message.content,
          ...(index === recent.length - 1 && message.attachments?.length ? { attachments: message.attachments } : {}),
        }));
      const { data, error: invokeError } = await supabase.functions.invoke('synnex-ai', {
        body: { classId, messages: conversation },
      });
      if (invokeError) throw invokeError;
      if (!data?.reply || typeof data.reply !== 'string') {
        throw new Error(data?.error || 'SYNNEX AI returned an invalid response.');
      }
      setMessages((current) => [...current, { role: 'assistant', content: data.reply }]);
    } catch (requestError) {
      let message = requestError?.message || 'Unable to reach SYNNEX AI. Please try again.';
      if (requestError?.context && typeof requestError.context.json === 'function') {
        try {
          const payload = await requestError.context.json();
          message = payload?.error || message;
        } catch {
          // Keep the original request error when the response has no JSON body.
        }
      }
      setError(message);
    } finally {
      setSending(false);
    }
  }

  return (
    <section className={`synnex-ai-zone${open ? ' is-open' : ''}`} aria-label="SYNNEX AI">
      <button
        type="button"
        className="synnex-ai-orb"
        aria-label={open ? 'Close SYNNEX AI panel' : 'Open SYNNEX AI panel'}
        aria-expanded={open}
        aria-controls="synnex-ai-panel"
        onClick={handleOrbClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        <span className="ai-orb-halo ai-orb-halo-one" aria-hidden="true" />
        <span className="ai-orb-halo ai-orb-halo-two" aria-hidden="true" />
        <span className="ai-orb-orbit ai-orb-orbit-one" aria-hidden="true" />
        <span className="ai-orb-orbit ai-orb-orbit-two" aria-hidden="true" />
        <span className="ai-orb-body" aria-hidden="true">
          <SynnexOrbGlassScene />
          <span className="ai-orb-glass-layer" />
          <span className="ai-orb-atmosphere" />
          <span className="ai-orb-particle ai-orb-particle-one" />
          <span className="ai-orb-particle ai-orb-particle-two" />
          <span className="ai-orb-particle ai-orb-particle-three" />
          <span className="ai-orb-sheen" />
          <span className="ai-orb-contour ai-orb-contour-one" />
          <span className="ai-orb-contour ai-orb-contour-two" />
          <span className="ai-orb-core-mark">S</span>
        </span>
        <span className="ai-orb-label">SYNNEX AI</span>
        <span className="ai-orb-caption">{open ? 'CORE ACTIVE' : 'TAP TO ACTIVATE'}</span>
      </button>

      {open && (
        <div className="synnex-ai-panel" id="synnex-ai-panel" role="region" aria-label="SYNNEX AI conversation">
          <div className="synnex-ai-panel-heading">
            <div>
              <span className="ai-panel-eyebrow">INTELLIGENCE LAYER</span>
              <h2>SYNNEX AI</h2>
            </div>
            <button
              type="button"
              className="ai-panel-close"
              aria-label="Close SYNNEX AI panel"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
          </div>

          <div className="ai-chat-transcript" ref={transcriptRef} aria-live="polite" aria-relevant="additions">
            {messages.map((message, index) => (
              <div
                className={`ai-chat-message ${message.role === 'user' ? 'is-user' : 'is-assistant'}`}
                key={`${message.role}-${index}`}
                ref={message.role === 'assistant' && index === messages.length - 1 ? latestAssistantRef : undefined}
              >
                <span className="ai-chat-author">{message.role === 'user' ? 'YOU' : 'SYNNEX AI'}</span>
                <p>{message.content}</p>
                {message.attachments?.map((file) => <span className="ai-chat-attachment-label" key={file.name}>📎 {file.name}</span>)}
                {message.role === 'assistant' && <button className="ai-chat-copy" type="button" onClick={() => copyResponse(message.content, index)}>{copiedMessage === index ? 'Copied' : 'Copy response'}</button>}
              </div>
            ))}
            {sending && (
              <div className="ai-chat-message is-assistant" role="status">
                <span className="ai-chat-author">SYNNEX AI</span>
                <p className="ai-typing-indicator">Thinking<span>.</span><span>.</span><span>.</span></p>
              </div>
            )}
          </div>

          <div className="ai-study-tools" aria-label="Study tools">
            <span className="ai-study-tools-label">STUDY TOOLS</span>
            <div className="ai-study-actions">
              {STUDY_ACTIONS.map((action) => (
                <button
                  className="ai-study-action"
                  key={action.label}
                  type="button"
                  disabled={sending || !classId}
                  onClick={() => setDraft(action.prompt)}
                >
                  {action.label}
                </button>
              ))}
            </div>
          </div>

          {error && <p className="ai-chat-error" role="alert">{error}</p>}
          {attachmentError && <p className="ai-chat-error" role="alert">{attachmentError}</p>}
          {!classId && <p className="ai-chat-error">Choose an approved class to use SYNNEX AI.</p>}

          <form className="ai-chat-form" onSubmit={handleSubmit}>
            <input ref={fileInputRef} className="ai-chat-file-input" type="file" accept="image/*,application/pdf,.txt,.md,.csv" onChange={(event) => { setAttachment(event.target.files?.[0] || null); setAttachmentError(''); event.target.value = ''; }} />
            <button className="ai-chat-attach" type="button" onClick={() => fileInputRef.current?.click()} disabled={sending || !classId}>+ Add photo or file</button>
            {attachment && <button className="ai-chat-file-chip" type="button" onClick={() => setAttachment(null)} aria-label="Remove attachment">📎 {attachment.name} ×</button>}
            <textarea
              className="ai-chat-input"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Ask SYNNEX AI anything..."
              aria-label="Message SYNNEX AI"
              maxLength={4000}
              rows={2}
              disabled={sending || !classId}
            />
            <button className="ai-chat-send" type="submit" disabled={sending || !classId || (!draft.trim() && !attachment)}>
              {sending ? '...' : 'Send'}
            </button>
          </form>
        </div>
      )}
    </section>
  );
}
