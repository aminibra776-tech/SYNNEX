import { useEffect, useState, useCallback } from 'react';
import { supabase } from '../supabaseClient';

const REP_ROLES = ['Founder', 'Class Representative', 'Assistant Class Representative'];

export default function UrgentBroadcastBanner({
  classId,
  classNameLabel,
  currentUserId,
  userRole,
}) {
  const [urgentAlert, setUrgentAlert] = useState(null);
  const [seenCount, setSeenCount] = useState(0);
  const [totalMembers, setTotalMembers] = useState(0);
  const [hasSeen, setHasSeen] = useState(false);
  const [submittingSeen, setSubmittingSeen] = useState(false);
  const [copied, setCopied] = useState(false);

  const isRep = REP_ROLES.includes(userRole);

  const fetchUrgentData = useCallback(async () => {
    if (!classId || !currentUserId) return;

    const nowIso = new Date().toISOString();

    // 1. Fetch the latest active urgent announcement for this class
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

    // 2. Fetch approved class count, seen count, and current user's receipt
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
        .eq('user_id', currentUserId)
        .maybeSingle(),
    ]);

    setTotalMembers(membersRes.count || 0);
    setSeenCount(viewsRes.count || 0);
    setHasSeen(Boolean(myViewRes.data));
  }, [classId, currentUserId]);

  useEffect(() => {
    fetchUrgentData();
  }, [fetchUrgentData]);

  // 3. Subscribe to live read receipts and unpin updates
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
          if (payload.new.user_id !== currentUserId) {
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
  }, [urgentAlert?.id, currentUserId]);

  // 4. Mark as Seen handler
  const handleMarkAsSeen = async () => {
    if (!urgentAlert || hasSeen || submittingSeen) return;

    setSubmittingSeen(true);
    setHasSeen(true);
    setSeenCount((prev) => prev + 1);

    const { error } = await supabase.from('announcement_views').upsert(
      {
        announcement_id: urgentAlert.id,
        user_id: currentUserId,
      },
      { onConflict: 'announcement_id,user_id', ignoreDuplicates: true }
    );

    if (error) {
      setHasSeen(false);
      setSeenCount((prev) => Math.max(0, prev - 1));
    }
    setSubmittingSeen(false);
  };

  // 5. 1-Tap WhatsApp Share + Clipboard Copy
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
      // Clipboard blocked in some WebViews; WhatsApp link still opens below
    }

    const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(formattedText)}`;
    window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
  };

  // 6. Rep action: unpin urgent broadcast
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
    <div className="mb-5 rounded-xl border border-amber-500/50 bg-slate-950/90 p-4 shadow-[0_0_25px_rgba(245,158,11,0.15)]">
      {/* Top Badge Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold tracking-wider text-amber-300 uppercase">
            <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
            Urgent Broadcast
          </span>
          <span className="text-xs text-slate-400">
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
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-rose-500/50 hover:text-rose-300"
          >
            Unpin Alert
          </button>
        )}
      </div>

      {/* Title & Body */}
      <h3 className="mt-2.5 text-base font-bold text-white">{urgentAlert.title}</h3>
      <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-300">
        {urgentAlert.body}
      </p>

      {/* Live Reach Progress Bar */}
      <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between text-xs">
          <span className="font-medium text-slate-300">
            Live Reach:{' '}
            <strong className="text-cyan-400">
              {seenCount} / {totalMembers || seenCount}
            </strong>{' '}
            students confirmed ({reachPercent}%)
          </span>
          {urgentAlert.expires_at && (
            <span className="text-slate-400">
              Expires{' '}
              {new Date(urgentAlert.expires_at).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          )}
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
          <div
            className="h-full rounded-full bg-gradient-to-r from-amber-400 to-cyan-400 transition-all duration-300"
            style={{ width: `${reachPercent}%` }}
          />
        </div>
      </div>

      {/* Action Buttons */}
      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={handleMarkAsSeen}
          disabled={hasSeen || submittingSeen}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            hasSeen
              ? 'cursor-default border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              : 'bg-cyan-500 text-slate-950 shadow-[0_0_15px_rgba(6,182,212,0.35)] hover:bg-cyan-400'
          }`}
        >
          {hasSeen ? '✓ Seen Confirmed' : 'Mark as Seen'}
        </button>

        <button
          type="button"
          onClick={handleWhatsAppShare}
          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-600/20 px-3.5 py-2 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-600/30"
        >
          <span>{copied ? 'Copied & Opening WhatsApp...' : 'Share to WhatsApp'}</span>
        </button>
      </div>
    </div>
  );
}