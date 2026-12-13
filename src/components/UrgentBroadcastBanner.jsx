import { useEffect, useState, useCallback } from 'react';
import { supabase } from '../supabaseClient';

const REP_ROLES = ['Founder', 'Class Representative', 'Assistant Class Representative'];

export default function UrgentBroadcastBanner({
  classId,
  classNameLabel,
  currentUserId,
  userRole,
}) {
  const [authUserId, setAuthUserId] = useState(currentUserId || null);
  const [urgentAlert, setUrgentAlert] = useState(null);
  const [seenCount, setSeenCount] = useState(0);
  const [totalMembers, setTotalMembers] = useState(0);
  const [hasSeen, setHasSeen] = useState(false);
  const [submittingSeen, setSubmittingSeen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const isRep = REP_ROLES.includes(userRole);
  const effectiveUserId = authUserId || currentUserId;

  useEffect(() => {
    let active = true;
    supabase.auth.getUser().then(({ data }) => {
      if (active && data?.user?.id) {
        setAuthUserId(data.user.id);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const fetchUrgentData = useCallback(async () => {
    if (!classId || !effectiveUserId) return;

    const nowIso = new Date().toISOString();

    const { data: alerts, error: alertError } = await supabase
      .from('announcements')
      .select('id, title, body, author_name, created_at, expires_at')
      .eq('class_id', classId)
      .eq('is_urgent', true)
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order('created_at', { ascending: false })
      .limit(1);

    if (alertError || !alerts || alerts.length === 0) {
      setUrgentAlert(null);
      return;
    }

    const activeAlert = alerts[0];
    setUrgentAlert(activeAlert);

    const [membersRes, viewsRes, myViewRes] = await Promise.all([
      supabase
        .from('class_memberships')
        .select('user_id', { count: 'exact', head: true })
        .eq('class_id', classId)
        .eq('status', 'approved'),
      supabase
        .from('announcement_views')
        .select('user_id', { count: 'exact', head: true })
        .eq('announcement_id', activeAlert.id),
      supabase
        .from('announcement_views')
        .select('user_id')
        .eq('announcement_id', activeAlert.id)
        .eq('user_id', effectiveUserId)
        .maybeSingle(),
    ]);

    setTotalMembers(membersRes.count || 0);
    setSeenCount(viewsRes.count || 0);
    setHasSeen(Boolean(myViewRes.data));
  }, [classId, effectiveUserId]);

  useEffect(() => {
    fetchUrgentData();
  }, [fetchUrgentData]);

  useEffect(() => {
    if (!urgentAlert?.id) return;

    const channel = supabase
      .channel(`urgent-broadcast-${urgentAlert.id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'announcement_views',
          filter: `announcement_id=eq.${urgentAlert.id}`,
        },
        (payload) => {
          if (payload.new.user_id !== effectiveUserId) {
            setSeenCount((prev) => prev + 1);
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'announcements',
          filter: `id=eq.${urgentAlert.id}`,
        },
        (payload) => {
          if (!payload.new.is_urgent) {
            setUrgentAlert(null);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [urgentAlert?.id, effectiveUserId]);

  const handleMarkAsSeen = async () => {
    if (!urgentAlert || hasSeen || submittingSeen || !effectiveUserId) return;

    setErrorMsg('');
    setSubmittingSeen(true);
    setHasSeen(true);
    setSeenCount((prev) => prev + 1);

    const { error } = await supabase.from('announcement_views').insert({
      announcement_id: urgentAlert.id,
      user_id: effectiveUserId,
    });

    if (error && error.code !== '23505') {
      console.error('Mark as seen failed:', error);
      setHasSeen(false);
      setSeenCount((prev) => Math.max(0, prev - 1));
      setErrorMsg(error.message || 'Could not confirm read receipt.');
    }
    setSubmittingSeen(false);
  };

  const handleWhatsAppShare = async () => {
    if (!urgentAlert) return;

    const shareUrl = `${window.location.origin}/?class=${encodeURIComponent(
      classId
    )}&alert=${encodeURIComponent(urgentAlert.id)}`;

    const formattedText = [
      `🚨 *URGENT CLASS UPDATE${classNameLabel ? ` — ${classNameLabel}` : ''}*`,
      `*${urgentAlert.title}*`,
      `${urgentAlert.body}`,
      ``,
      `✅ Confirm you saw this & view class files on Synnex:`,
      shareUrl,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(formattedText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard blocked in some WebViews; WhatsApp still opens below
    }

    const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(formattedText)}`;
    window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
  };

  const handleUnpin = async () => {
    if (!urgentAlert || !isRep) return;

    const { error } = await supabase
      .from('announcements')
      .update({ is_urgent: false })
      .eq('id', urgentAlert.id);

    if (!error) {
      setUrgentAlert(null);
    }
  };

  if (!urgentAlert) return null;

  const reachPercent =
    totalMembers > 0 ? Math.min(100, Math.round((seenCount / totalMembers) * 100)) : 0;

  return (
    <div
      style={{
        marginBottom: '20px',
        borderRadius: '14px',
        border: '1px solid rgba(245, 158, 11, 0.55)',
        background: 'rgba(15, 23, 42, 0.94)',
        padding: '16px 18px',
        boxShadow: '0 0 24px rgba(245, 158, 11, 0.14)',
      }}
    >
      {/* Top Badge Row */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              borderRadius: '999px',
              border: '1px solid rgba(251, 191, 36, 0.45)',
              background: 'rgba(245, 158, 11, 0.15)',
              padding: '3px 10px',
              fontSize: '0.72rem',
              fontWeight: 700,
              letterSpacing: '0.06em',
              color: '#fcd34d',
              textTransform: 'uppercase',
            }}
          >
            <span
              style={{
                width: '7px',
                height: '7px',
                borderRadius: '50%',
                backgroundColor: '#fbbf24',
                boxShadow: '0 0 8px #fbbf24',
              }}
            />
            Urgent Broadcast
          </span>
          <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
            {new Date(urgentAlert.created_at).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        </div>

        {isRep && (
          <button
            type="button"
            onClick={handleUnpin}
            style={{
              borderRadius: '8px',
              border: '1px solid #334155',
              background: '#0f172a',
              padding: '4px 10px',
              fontSize: '0.75rem',
              fontWeight: 500,
              color: '#cbd5e1',
              cursor: 'pointer',
            }}
          >
            Unpin Alert
          </button>
        )}
      </div>

      {/* Title & Body */}
      <h3
        style={{
          margin: '10px 0 4px 0',
          fontSize: '1.05rem',
          fontWeight: 700,
          color: '#ffffff',
        }}
      >
        {urgentAlert.title}
      </h3>
      <p
        style={{
          margin: 0,
          whiteSpace: 'pre-line',
          fontSize: '0.88rem',
          lineHeight: 1.55,
          color: '#cbd5e1',
        }}
      >
        {urgentAlert.body}
      </p>

      {/* Live Reach Progress Bar */}
      <div style={{ marginTop: '14px' }}>
        <div
          style={{
            marginBottom: '6px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '0.76rem',
          }}
        >
          <span style={{ fontWeight: 500, color: '#cbd5e1' }}>
            Live Reach:{' '}
            <strong style={{ color: '#22d3ee' }}>
              {seenCount} / {totalMembers || seenCount}
            </strong>{' '}
            students confirmed ({reachPercent}%)
          </span>
          {urgentAlert.expires_at && (
            <span style={{ color: '#94a3b8' }}>
              Expires{' '}
              {new Date(urgentAlert.expires_at).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          )}
        </div>
        <div
          style={{
            height: '6px',
            width: '100%',
            overflow: 'hidden',
            borderRadius: '999px',
            backgroundColor: '#1e293b',
          }}
        >
          <div
            style={{
              height: '100%',
              width: `${reachPercent}%`,
              borderRadius: '999px',
              background: 'linear-gradient(90deg, #fbbf24 0%, #22d3ee 100%)',
              transition: 'width 0.3s ease',
            }}
          />
        </div>
      </div>

      {/* Action Buttons */}
      <div
        style={{
          marginTop: '14px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: '10px',
        }}
      >
        <button
          type="button"
          onClick={handleMarkAsSeen}
          disabled={hasSeen || submittingSeen}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            borderRadius: '8px',
            padding: '8px 14px',
            fontSize: '0.8rem',
            fontWeight: 600,
            cursor: hasSeen ? 'default' : 'pointer',
            border: hasSeen ? '1px solid rgba(16, 185, 129, 0.45)' : 'none',
            background: hasSeen ? 'rgba(16, 185, 129, 0.16)' : '#06b6d4',
            color: hasSeen ? '#6ee7b7' : '#020617',
            boxShadow: hasSeen ? 'none' : '0 0 14px rgba(6, 182, 212, 0.35)',
          }}
        >
          {hasSeen ? '✓ Seen Confirmed' : 'Mark as Seen'}
        </button>

        <button
          type="button"
          onClick={handleWhatsAppShare}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            borderRadius: '8px',
            border: '1px solid rgba(16, 185, 129, 0.45)',
            background: 'rgba(5, 150, 105, 0.18)',
            padding: '8px 14px',
            fontSize: '0.8rem',
            fontWeight: 600,
            color: '#6ee7b7',
            cursor: 'pointer',
          }}
        >
          {copied ? 'Copied & Opening WhatsApp...' : 'Share to WhatsApp'}
        </button>
      </div>

      {errorMsg && (
        <p style={{ margin: '8px 0 0 0', fontSize: '0.75rem', color: '#fca5a5' }}>
          {errorMsg}
        </p>
      )}
    </div>
  );
}