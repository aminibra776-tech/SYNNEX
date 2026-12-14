import { useState, useEffect, useCallback } from 'react';
import { supabase } from './supabaseClient';
import './App.css';
import UrgentBroadcastBanner from './components/UrgentBroadcastBanner';
import SynnexAIOrb from './components/SynnexAIOrb';
const NAV_ITEMS = [
  { id: 'announcements', label: 'Announcements' },
  { id: 'discussions', label: 'Class Discussions' },
  { id: 'deadlines', label: 'Academic Deadlines' },
  { id: 'resources', label: 'Notes & Past Papers' },
  { id: 'members', label: 'Class Access & Roles' },
];

const MAX_STORAGE_MB = 1024; // 1 GB strict cap per class

const ROLE_RANK = {
  Founder: 0,
  'Class Representative': 1,
  'Assistant Class Representative': 2,
  Student: 3,
};

export default function App() {
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [profile, setProfile] = useState(null);

  // Memberships & Hierarchy
  const [myMemberships, setMyMemberships] = useState([]);
  const [activeClassId, setActiveClassId] = useState('');
  const [activeTab, setActiveTab] = useState('announcements');
  const [workspaceOpen, setWorkspaceOpen] = useState(false);

  // Auth Gate Forms
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'join' | 'create'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [instNameInput, setInstNameInput] = useState('');
  const [deptNameInput, setDeptNameInput] = useState('');
  const [classNameInput, setClassNameInput] = useState('');
  const [newClassCodeInput, setNewClassCodeInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authFeedback, setAuthFeedback] = useState({ type: '', text: '' });

  // Active Class Data
  const [announcements, setAnnouncements] = useState([]);
  const [discussions, setDiscussions] = useState([]);
  const [deadlines, setDeadlines] = useState([]);
  const [resources, setResources] = useState([]);
  const [classRoster, setClassRoster] = useState([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState('');

  // Module Form Inputs
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
const [isUrgent, setIsUrgent] = useState(false);
const [expiryHours, setExpiryHours] = useState(24);
  const [discUnit, setDiscUnit] = useState('');
  const [discQuestion, setDiscQuestion] = useState('');
  const [replyDrafts, setReplyDrafts] = useState({});

  const [dlUnit, setDlUnit] = useState('');
  const [dlTitle, setDlTitle] = useState('');
  const [dlDate, setDlDate] = useState('');
  const [dlType, setDlType] = useState('Assignment');

  const [resUnit, setResUnit] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');

  // Modal for creating/joining additional classes when already signed in
  const [showClassModal, setShowClassModal] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [modalInst, setModalInst] = useState('');
  const [modalDept, setModalDept] = useState('');
  const [modalClass, setModalClass] = useState('');
  const [modalCode, setModalCode] = useState('');
  const [modalJoinCode, setModalJoinCode] = useState('');
  const [modalFeedback, setModalFeedback] = useState({ type: '', text: '' });

  // Privileged class creation and invite-code redemption happen in vetted
  // database functions, never through client-assigned roles or open class reads.
  async function createClassAsRep(instName, deptName, clsName, code) {
    const { data, error } = await supabase.rpc('create_class_as_rep', {
      p_institution_name: instName.trim(),
      p_department_name: deptName.trim(),
      p_class_name: clsName.trim(),
      p_invite_code: code.trim().toUpperCase(),
    });
    if (error) {
      if (error.code === '23505') {
        throw new Error('That class invite code is already taken. Pick another.');
      }
      throw error;
    }
    return data;
  }

  async function requestClassMembership(code) {
    const { data, error } = await supabase.rpc('request_class_membership', {
      p_invite_code: code.trim().toUpperCase(),
    });
    if (error) {
      if (error.code === '23505') {
        throw new Error('You already have an active or pending request for this class.');
      }
      throw error;
    }
    return data;
  }

  // Load user profile & memberships
  const loadUserContext = useCallback(async (user) => {
    if (!user) {
      setProfile(null);
      setMyMemberships([]);
      setActiveClassId('');
      setAnnouncements([]);
      setDiscussions([]);
      setDeadlines([]);
      setResources([]);
      setClassRoster([]);
      setDataError('');
      setDataLoading(false);
      setAuthLoading(false);
      return;
    }

    setAuthLoading(true);
    try {
      const { data: existingProfile, error: profileReadError } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', user.id)
        .maybeSingle();
      if (profileReadError) throw profileReadError;

      let prof = existingProfile;
      if (!prof) {
        const fallbackName =
          user.user_metadata?.full_name || user.email?.split('@')[0] || 'Student';
        const { data: inserted, error: profileInsertError } = await supabase
          .from('profiles')
          .insert({
            id: user.id,
            full_name: fallbackName,
            email: user.email || '',
          })
          .select('*')
          .single();
        if (profileInsertError) throw profileInsertError;
        prof = inserted;
      }
      setProfile(prof);

      const { data: mems, error: membershipError } = await supabase
        .from('class_memberships')
        .select(`
          id,
          role,
          status,
          class_id,
          classes (
            id,
            name,
            invite_code,
            departments (
              id,
              name,
              institutions (
                id,
                name
              )
            )
          )
        `)
        .eq('user_id', user.id);
      if (membershipError) throw membershipError;

      const list = mems || [];
      setMyMemberships(list);

      const approved = list.filter((m) => m.status === 'approved');
      if (approved.length > 0) {
        setActiveClassId((prev) =>
          approved.some((m) => m.class_id === prev) ? prev : approved[0].class_id
        );
      } else {
        setActiveClassId('');
      }
      setAuthFeedback({ type: '', text: '' });
    } catch (error) {
      setProfile(null);
      setMyMemberships([]);
      setActiveClassId('');
      setAnnouncements([]);
      setDiscussions([]);
      setDeadlines([]);
      setResources([]);
      setClassRoster([]);
      setAuthFeedback({
        type: 'error',
        text: `Unable to load your SYNNEX account: ${error.message}`,
      });
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session: initialSession } }) => {
      setSession(initialSession);
      loadUserContext(initialSession?.user || null);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      loadUserContext(nextSession?.user || null);
    });

    return () => subscription.unsubscribe();
  }, [loadUserContext]);

  // Load isolated class data whenever activeClassId changes
  const loadClassData = useCallback(async (classId) => {
    if (!classId) {
      setAnnouncements([]);
      setDiscussions([]);
      setDeadlines([]);
      setResources([]);
      setClassRoster([]);
      setDataError('');
      setDataLoading(false);
      return;
    }
    setDataLoading(true);
    setDataError('');

    const [annRes, discRes, repRes, dlRes, resRes, rosterRes] = await Promise.all([
      supabase
        .from('announcements')
        .select('*')
        .eq('class_id', classId)
        .order('created_at', { ascending: false }),
      supabase
        .from('discussions')
        .select('*')
        .eq('class_id', classId)
        .order('created_at', { ascending: false }),
      supabase
        .from('discussion_replies')
        .select('*')
        .eq('class_id', classId)
        .order('created_at', { ascending: true }),
      supabase
        .from('deadlines')
        .select('*')
        .eq('class_id', classId)
        .order('due_date', { ascending: true }),
      supabase
        .from('resources')
        .select('*')
        .eq('class_id', classId)
        .order('created_at', { ascending: false }),
      supabase
        .from('class_memberships')
        .select('id, user_id, role, status, profiles(full_name, email)')
        .eq('class_id', classId),
    ]);

    const queryError = [annRes, discRes, repRes, dlRes, resRes, rosterRes]
      .find((result) => result.error)?.error;
    if (queryError) {
      setAnnouncements([]);
      setDiscussions([]);
      setDeadlines([]);
      setResources([]);
      setClassRoster([]);
      setDataError(queryError.message);
      setDataLoading(false);
      return;
    }

    setAnnouncements(annRes.data || []);

    const repliesByThread = {};
    (repRes.data || []).forEach((r) => {
      if (!repliesByThread[r.discussion_id]) repliesByThread[r.discussion_id] = [];
      repliesByThread[r.discussion_id].push(r);
    });
    setDiscussions(
      (discRes.data || []).map((d) => ({
        ...d,
        replies: repliesByThread[d.id] || [],
      }))
    );

    setDeadlines(dlRes.data || []);
    setResources(resRes.data || []);
    setClassRoster(rosterRes.data || []);
    setDataLoading(false);
  }, []);

  const approvedMemberships = myMemberships.filter((m) => m.status === 'approved');
  const currentMembership =
    approvedMemberships.find((m) => m.class_id === activeClassId) ||
    approvedMemberships[0];

  useEffect(() => {
    if (currentMembership?.class_id) {
      loadClassData(currentMembership.class_id);
    }
  }, [currentMembership?.class_id, loadClassData]);

  if (authLoading) {
    return (
      <div className="auth-screen">
        <div className="auth-card" style={{ textAlign: 'center' }}>
          <div className="brand-title">SYNNEX</div>
          <p style={{ color: 'var(--text-muted)', marginTop: '0.5rem' }}>
            Connecting to SYNNEX Cloud...
          </p>
        </div>
      </div>
    );
  }

  // 1. LOGGED OUT: Sign In / Join Class / Create New Class
  if (!session) {
    async function handleSignIn(e) {
      e.preventDefault();
      setAuthFeedback({ type: '', text: '' });
      setAuthBusy(true);
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      setAuthBusy(false);
      if (error) {
        setAuthFeedback({ type: 'error', text: error.message });
      }
    }

    async function handleJoinClassSignUp(e) {
      e.preventDefault();
      setAuthFeedback({ type: '', text: '' });
      if (!fullName.trim() || !email.trim() || !password || !inviteCodeInput.trim()) {
        setAuthFeedback({
          type: 'error',
          text: 'Fill in your name, email, password, and class invite code.',
        });
        return;
      }

      setAuthBusy(true);
      try {
        const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { full_name: fullName.trim() } },
        });
        if (signUpErr) throw signUpErr;

        const user = signUpData.user;
        if (!user) throw new Error('Account created. Please check your email and sign in.');

        if (!signUpData.session) {
          setAuthFeedback({
            type: 'success',
            text: 'Account created. Verify your email, sign in, then request access using your class invite code.',
          });
          return;
        }

        const { error: profileError } = await supabase.from('profiles').upsert({
          id: user.id,
          full_name: fullName.trim(),
          email: email.trim(),
        });
        if (profileError) throw profileError;

        await requestClassMembership(inviteCodeInput);
        await loadUserContext(user);
      } catch (err) {
        setAuthFeedback({ type: 'error', text: err.message });
      } finally {
        setAuthBusy(false);
      }
    }

    async function handleCreateClassSignUp(e) {
      e.preventDefault();
      setAuthFeedback({ type: '', text: '' });
      if (
        !fullName.trim() ||
        !email.trim() ||
        !password ||
        !instNameInput.trim() ||
        !deptNameInput.trim() ||
        !classNameInput.trim() ||
        !newClassCodeInput.trim()
      ) {
        setAuthFeedback({
          type: 'error',
          text: 'Complete all fields including University/College, Department, Class, and Invite Code.',
        });
        return;
      }

      setAuthBusy(true);
      try {
        const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { full_name: fullName.trim() } },
        });
        if (signUpErr) throw signUpErr;

        const user = signUpData.user;
        if (!user) throw new Error('Account created. Please check your email and sign in.');

        if (!signUpData.session) {
          setAuthFeedback({
            type: 'success',
            text: 'Account created. Verify your email, sign in, then launch your class from the waiting room.',
          });
          return;
        }

        const { error: profileError } = await supabase.from('profiles').upsert({
          id: user.id,
          full_name: fullName.trim(),
          email: email.trim(),
        });
        if (profileError) throw profileError;

        const createdClass = await createClassAsRep(
          instNameInput,
          deptNameInput,
          classNameInput,
          newClassCodeInput
        );

        await loadUserContext(user);
        setActiveClassId(createdClass.class_id);
      } catch (err) {
        setAuthFeedback({ type: 'error', text: err.message });
      } finally {
        setAuthBusy(false);
      }
    }

    return (
      <div className="auth-screen">
        <div className="auth-card">
          <div className="brand-title">SYNNEX</div>
          <div className="brand-subtitle">
            University/College → Department → Class Academic Hub
          </div>

          <div className="auth-tabs">
            <button
              type="button"
              className={`auth-tab ${authMode === 'login' ? 'active' : ''}`}
              onClick={() => {
                setAuthMode('login');
                setAuthFeedback({ type: '', text: '' });
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              className={`auth-tab ${authMode === 'join' ? 'active' : ''}`}
              onClick={() => {
                setAuthMode('join');
                setAuthFeedback({ type: '', text: '' });
              }}
            >
              Join Class
            </button>
            <button
              type="button"
              className={`auth-tab ${authMode === 'create' ? 'active' : ''}`}
              onClick={() => {
                setAuthMode('create');
                setAuthFeedback({ type: '', text: '' });
              }}
            >
              New Class
            </button>
          </div>

          {authFeedback.text && (
            <div
              className={
                authFeedback.type === 'error' ? 'error-banner' : 'success-banner'
              }
              style={{ marginBottom: '0.9rem' }}
            >
              {authFeedback.text}
            </div>
          )}

          {authMode === 'login' && (
            <form className="form-grid" onSubmit={handleSignIn}>
              <input
                className="input-field"
                type="email"
                placeholder="Email Address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <input
                className="input-field"
                type="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button type="submit" className="btn-primary" disabled={authBusy}>
                {authBusy ? 'Signing in...' : 'Sign In to SYNNEX'}
              </button>
            </form>
          )}

          {authMode === 'join' && (
            <form className="form-grid" onSubmit={handleJoinClassSignUp}>
              <input
                className="input-field"
                placeholder="Your Full Name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
              <input
                className="input-field"
                type="email"
                placeholder="Your Email Address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <input
                className="input-field"
                type="password"
                placeholder="Create Password (min 6 characters)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <input
                className="input-field"
                placeholder="Class Invite Code"
                value={inviteCodeInput}
                onChange={(e) => setInviteCodeInput(e.target.value)}
              />
              <button type="submit" className="btn-primary" disabled={authBusy}>
                {authBusy ? 'Submitting...' : 'Create Account & Request Class Entry'}
              </button>
            </form>
          )}

          {authMode === 'create' && (
            <form className="form-grid" onSubmit={handleCreateClassSignUp}>
              <input
                className="input-field"
                placeholder="Your Name (Class Representative)"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
              <input
                className="input-field"
                type="email"
                placeholder="Your Email Address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <input
                className="input-field"
                type="password"
                placeholder="Create Password (min 6 characters)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <input
                className="input-field"
                placeholder="1. University / College Name"
                value={instNameInput}
                onChange={(e) => setInstNameInput(e.target.value)}
              />
              <input
                className="input-field"
                placeholder="2. Department Name"
                value={deptNameInput}
                onChange={(e) => setDeptNameInput(e.target.value)}
              />
              <input
                className="input-field"
                placeholder="3. Class Name (e.g., BSc Nursing • Year 1)"
                value={classNameInput}
                onChange={(e) => setClassNameInput(e.target.value)}
              />
              <input
                className="input-field"
                placeholder="Unique Class Invite Code (e.g., NUR-Y1-2026)"
                value={newClassCodeInput}
                onChange={(e) => setNewClassCodeInput(e.target.value)}
              />
              <button type="submit" className="btn-primary" disabled={authBusy}>
                {authBusy ? 'Provisioning...' : 'Launch Isolated Class Hub'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // 2. LOGGED IN, BUT NO APPROVED CLASS YET (Waiting Room / Join or Create)
  if (!currentMembership) {
    const pendingList = myMemberships.filter((m) => m.status === 'pending');

    async function handleWaitingJoin(e) {
      e.preventDefault();
      setAuthFeedback({ type: '', text: '' });
      try {
        const targetClass = await requestClassMembership(inviteCodeInput);
        setInviteCodeInput('');
        setAuthFeedback({
          type: 'success',
          text: `Request sent to ${targetClass.class_name}. Refresh once your Class Rep approves.`,
        });
        await loadUserContext(session.user);
      } catch (error) {
        setAuthFeedback({ type: 'error', text: error.message });
      }
    }

    async function handleWaitingCreate(e) {
      e.preventDefault();
      setAuthFeedback({ type: '', text: '' });
      if (
        !instNameInput.trim() ||
        !deptNameInput.trim() ||
        !classNameInput.trim() ||
        !newClassCodeInput.trim()
      ) {
        setAuthFeedback({
          type: 'error',
          text: 'Fill in University/College, Department, Class Name, and Invite Code.',
        });
        return;
      }
      try {
        const createdClass = await createClassAsRep(
          instNameInput,
          deptNameInput,
          classNameInput,
          newClassCodeInput
        );
        await loadUserContext(session.user);
        setActiveClassId(createdClass.class_id);
      } catch (err) {
        setAuthFeedback({ type: 'error', text: err.message });
      }
    }

    return (
      <div className="auth-screen">
        <div className="auth-card">
          <div className="card-header">
            <div>
              <div className="brand-title">SYNNEX</div>
              <div className="brand-subtitle">
                Signed in as {profile?.full_name} ({session.user.email})
              </div>
            </div>
            <button
              type="button"
              className="btn-danger"
              onClick={() => supabase.auth.signOut()}
            >
              Sign Out
            </button>
          </div>

          {pendingList.length > 0 && (
            <div className="card" style={{ marginTop: '1rem' }}>
              <span className="badge badge-warn">Awaiting Class Rep Approval</span>
              {pendingList.map((p) => (
                <p key={p.id} style={{ marginTop: '0.5rem', fontSize: '0.88rem' }}>
                  <strong>{p.classes?.name}</strong> (
                  {p.classes?.departments?.institutions?.name})
                </p>
              ))}
              <button
                type="button"
                className="btn-secondary"
                style={{ marginTop: '0.75rem' }}
                onClick={() => loadUserContext(session.user)}
              >
                Check Approval Status
              </button>
            </div>
          )}

          {authFeedback.text && (
            <div
              className={
                authFeedback.type === 'error' ? 'error-banner' : 'success-banner'
              }
              style={{ marginTop: '0.9rem' }}
            >
              {authFeedback.text}
            </div>
          )}

          <form className="form-grid" style={{ marginTop: '1rem' }} onSubmit={handleWaitingJoin}>
            <strong>Join a Class with Invite Code</strong>
            <input
              className="input-field"
              placeholder="Class Invite Code"
              value={inviteCodeInput}
              onChange={(e) => setInviteCodeInput(e.target.value)}
            />
            <button type="submit" className="btn-primary">
              Request Access
            </button>
          </form>

          <form className="form-grid" style={{ marginTop: '1.25rem' }} onSubmit={handleWaitingCreate}>
            <strong>Or Launch a New Class as Class Rep</strong>
            <input
              className="input-field"
              placeholder="1. University / College Name"
              value={instNameInput}
              onChange={(e) => setInstNameInput(e.target.value)}
            />
            <input
              className="input-field"
              placeholder="2. Department Name"
              value={deptNameInput}
              onChange={(e) => setDeptNameInput(e.target.value)}
            />
            <input
              className="input-field"
              placeholder="3. Class Name"
              value={classNameInput}
              onChange={(e) => setClassNameInput(e.target.value)}
            />
            <input
              className="input-field"
              placeholder="Unique Invite Code"
              value={newClassCodeInput}
              onChange={(e) => setNewClassCodeInput(e.target.value)}
            />
            <button type="submit" className="btn-secondary">
              Create Isolated Class
            </button>
          </form>
        </div>
      </div>
    );
  }

  // 3. APPROVED MEMBER WORKSPACE
  const currentClass = currentMembership.classes;
  const currentDepartment = currentClass?.departments;
  const currentInstitution = currentDepartment?.institutions;

  const role = currentMembership.role;
  const isClassRep = role === 'Founder' || role === 'Class Representative';
  const isAssistantRep = role === 'Assistant Class Representative';
  const canModerate = isClassRep || isAssistantRep;

  const pendingMembers = classRoster.filter((m) => m.status === 'pending');
  const approvedMembers = classRoster.filter((m) => m.status === 'approved');

  // Strict Class Hierarchy: Class Representative -> Assistant Class Representative -> Student
  const sortedRoster = [...approvedMembers].sort((a, b) => {
    const rankDiff = (ROLE_RANK[a.role] ?? 99) - (ROLE_RANK[b.role] ?? 99);
    if (rankDiff !== 0) return rankDiff;
    return (a.profiles?.full_name || '').localeCompare(
      b.profiles?.full_name || ''
    );
  });

  const usedMB = Number(
    resources.reduce((sum, item) => sum + Number(item.size_mb), 0).toFixed(1)
  );
  const storagePercent = Math.min(
    100,
    Math.round((usedMB / MAX_STORAGE_MB) * 100)
  );

  // Module Action Handlers (Supabase Live)
  async function handlePostAnnouncement(e) {
    e.preventDefault();
    if (!annTitle.trim() || !annBody.trim()) return;
    const { error } = await supabase.from('announcements').insert({
      class_id: currentClass.id,
      title: annTitle.trim(),
      body: annBody.trim(),
      author_name: `${profile.full_name} (${role})`,
      tag: 'Official',is_urgent: ['Founder', 'Class Representative', 'Assistant Class Representative'].includes(role) ? isUrgent : false,
      expires_at: ['Founder', 'Class Representative', 'Assistant Class Representative'].includes(role) && isUrgent ? new Date(Date.now() + expiryHours * 60 * 60 * 1000).toISOString() : null,
    });
    if (error) {
      alert('Could not post announcement: ' + error.message);
      return;
    }
    setAnnTitle('');
    setAnnBody('');setIsUrgent(false);
    loadClassData(currentClass.id);
  }

  async function handleCreateThread(e) {
    e.preventDefault();
    if (!discQuestion.trim()) return;
    const { error } = await supabase.from('discussions').insert({
      class_id: currentClass.id,
      unit: discUnit.trim() || 'General',
      question: discQuestion.trim(),
      author_name: `${profile.full_name} (${role})`,
    });
    if (error) {
      alert('Could not create discussion thread: ' + error.message);
      return;
    }
    setDiscUnit('');
    setDiscQuestion('');
    loadClassData(currentClass.id);
  }

  async function handleAddReply(threadId) {
    const text = (replyDrafts[threadId] || '').trim();
    if (!text) return;
    const { error } = await supabase.from('discussion_replies').insert({
      discussion_id: threadId,
      class_id: currentClass.id,
      author_name: `${profile.full_name} (${role})`,
      text,
    });
    if (error) {
      alert('Could not post reply: ' + error.message);
      return;
    }
    setReplyDrafts({ ...replyDrafts, [threadId]: '' });
    loadClassData(currentClass.id);
  }

  async function handleAddDeadline(e) {
    e.preventDefault();
    if (!dlTitle.trim() || !dlDate) return;
    const { error } = await supabase.from('deadlines').insert({
      class_id: currentClass.id,
      unit: dlUnit.trim() || 'Unit',
      title: dlTitle.trim(),
      due_date: dlDate,
      type: dlType,
    });
    if (error) {
      alert('Could not save deadline: ' + error.message);
      return;
    }
    setDlUnit('');
    setDlTitle('');
    setDlDate('');
    loadClassData(currentClass.id);
  }

  function handleFileSelect(e) {
    setUploadError('');
    const file = e.target.files?.[0];
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const lower = file.name.toLowerCase();
    const isVideo =
      file.type.startsWith('video/') ||
      ['.mp4', '.mkv', '.avi', '.mov', '.webm'].some((ext) =>
        lower.endsWith(ext)
      );

    if (isVideo) {
      setUploadError(
        'Video uploads are strictly disabled on SYNNEX to protect each class’s 1 GB storage cap.'
      );
      e.target.value = '';
      setSelectedFile(null);
      return;
    }

    const allowedExts = [
      '.pdf',
      '.doc',
      '.docx',
      '.ppt',
      '.pptx',
      '.txt',
      '.png',
      '.jpg',
      '.jpeg',
    ];
    if (!allowedExts.some((ext) => lower.endsWith(ext))) {
      setUploadError(
        'Unsupported format. Upload PDFs, Word/PPT notes, or clear page scans only.'
      );
      e.target.value = '';
      setSelectedFile(null);
      return;
    }

    setSelectedFile(file);
  }

  async function handleUploadResource(e) {
    e.preventDefault();
    setUploadError('');
    if (!selectedFile) {
      setUploadError('Choose a PDF or document file first.');
      return;
    }
    const fileMB = Math.max(
      0.1,
      Number((selectedFile.size / (1024 * 1024)).toFixed(2))
    );
    if (usedMB + fileMB > MAX_STORAGE_MB) {
      setUploadError(
        `Upload exceeds ${currentClass.name}’s isolated 1 GB (1024 MB) storage cap.`
      );
      return;
    }

    setUploading(true);
    let uploadedPath = null;
    try {
      const safeName = selectedFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storagePath = `${currentClass.id}/${Date.now()}_${safeName}`;

      const { error: storageErr } = await supabase.storage
        .from('synnex-vault')
        .upload(storagePath, selectedFile);
      if (storageErr) throw storageErr;
      uploadedPath = storagePath;

      const ext = selectedFile.name.split('.').pop()?.toUpperCase() || 'DOC';
      const { error: dbErr } = await supabase.from('resources').insert({
        class_id: currentClass.id,
        title: selectedFile.name,
        unit: resUnit.trim() || 'General Notes',
        file_path: storagePath,
        file_type: ext,
        size_mb: fileMB,
        uploaded_by: `${profile.full_name} (${role})`,
      });
      if (dbErr) throw dbErr;

      uploadedPath = null;
      setSelectedFile(null);
      setResUnit('');
      e.target.reset();
      await loadClassData(currentClass.id);
    } catch (err) {
      if (uploadedPath) {
        const { error: cleanupError } = await supabase.storage
          .from('synnex-vault')
          .remove([uploadedPath]);
        if (cleanupError) {
          setUploadError(`${err.message}. Cleanup also failed: ${cleanupError.message}`);
        } else {
          setUploadError(err.message);
        }
      } else {
        setUploadError(err.message);
      }
    } finally {
      setUploading(false);
    }
  }

  async function handleDownloadFile(resItem) {
    const { data, error } = await supabase.storage
      .from('synnex-vault')
      .createSignedUrl(resItem.file_path, 60);
    if (error || !data?.signedUrl) {
      alert('Unable to generate download link: ' + (error?.message || 'Error'));
      return;
    }
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
  }

  async function handleDeleteResource(resItem) {
    const { error } = await supabase
      .from('resources')
      .delete()
      .eq('id', resItem.id);
    if (error) {
      alert('Could not delete file: ' + error.message);
      return;
    }
    const { error: storageError } = await supabase.storage
      .from('synnex-vault')
      .remove([resItem.file_path]);
    if (storageError) {
      alert(
        'The resource record was removed, but its stored file could not be cleaned up. ' +
        'Please contact your class representative so the unused storage can be recovered. ' +
        storageError.message
      );
    }
    await loadClassData(currentClass.id);
  }

  async function handleApproveMember(membershipId) {
    const { error } = await supabase
      .from('class_memberships')
      .update({ status: 'approved' })
      .eq('id', membershipId);
    if (error) {
      alert('Could not approve student: ' + error.message);
      return;
    }
    loadClassData(currentClass.id);
  }

  async function handleRemoveMember(membershipId) {
    const { error } = await supabase
      .from('class_memberships')
      .delete()
      .eq('id', membershipId);
    if (error) {
      alert('Could not remove member: ' + error.message);
      return;
    }
    loadClassData(currentClass.id);
  }

  async function handleRoleChange(membershipId, newRole) {
    const { error } = await supabase
      .from('class_memberships')
      .update({ role: newRole })
      .eq('id', membershipId);
    if (error) {
      alert('Could not update role: ' + error.message);
      return;
    }
    loadClassData(currentClass.id);
  }

  async function handleCreateClassModal(e) {
    e.preventDefault();
    setModalFeedback({ type: '', text: '' });
    if (
      !modalInst.trim() ||
      !modalDept.trim() ||
      !modalClass.trim() ||
      !modalCode.trim()
    ) {
      setModalFeedback({
        type: 'error',
        text: 'Fill in University/College, Department, Class Name, and Invite Code.',
      });
      return;
    }
    try {
      const createdClass = await createClassAsRep(
        modalInst,
        modalDept,
        modalClass,
        modalCode
      );
      setModalInst('');
      setModalDept('');
      setModalClass('');
      setModalCode('');
      setShowClassModal(false);
      await loadUserContext(session.user);
      setActiveClassId(createdClass.class_id);
    } catch (err) {
      setModalFeedback({ type: 'error', text: err.message });
    }
  }

  async function handleJoinClassModal(e) {
    e.preventDefault();
    setModalFeedback({ type: '', text: '' });
    try {
      const target = await requestClassMembership(modalJoinCode);
      setModalJoinCode('');
      setModalFeedback({
        type: 'success',
        text: `Request sent to "${target.class_name}". It will appear in your switcher once approved.`,
      });
      await loadUserContext(session.user);
    } catch (error) {
      setModalFeedback({ type: 'error', text: error.message });
    }
  }

  return (
    <div className="app-shell">
      {dataError && (
        <div className="error-banner" role="alert" style={{ margin: '0.75rem' }}>
          Could not load class data: {dataError}
        </div>
      )}
      <aside className="sidebar">
        <div className="brand-box">
          <div className="brand-title">SYNNEX</div>
          <div className="brand-subtitle">{currentInstitution?.name}</div>
        </div>

        <div className="hierarchy-card">
          <span className="hierarchy-label">Department &amp; Active Class</span>
          <div className="hierarchy-path">{currentDepartment?.name}</div>
          <select
            className="role-select"
            style={{ width: '100%' }}
            value={currentClass.id}
            onChange={(e) => setActiveClassId(e.target.value)}
          >
            {approvedMemberships.map((m) => (
              <option key={m.class_id} value={m.class_id}>
                {m.classes?.name} ({m.role})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn-secondary"
            style={{ width: '100%', fontSize: '0.78rem', padding: '0.35rem' }}
            onClick={() => {
              setModalMode('create');
              setModalFeedback({ type: '', text: '' });
              setShowClassModal(true);
            }}
          >
            + New or Join Class
          </button>
        </div>

        <nav className="nav-list">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              className={`nav-btn ${activeTab === item.id ? 'active' : ''}`}
              onClick={() => setActiveTab(item.id)}
            >
              <span>{item.label}</span>
              {item.id === 'members' && canModerate && pendingMembers.length > 0 && (
                <span className="badge badge-warn">{pendingMembers.length}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="storage-box">
          <div className="storage-header">
            <span>Class Storage</span>
            <span>{usedMB} MB / 1 GB</span>
          </div>
          <div className="storage-bar">
            <div
              className="storage-fill"
              style={{ width: `${storagePercent}%` }}
            />
          </div>
          <div className="storage-note">
            Isolated to this class • Docs only • No videos
          </div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-context">
            <div className="breadcrumb-pill">
              <span>{currentInstitution?.name}</span>
              <span className="breadcrumb-sep">/</span>
              <span>{currentDepartment?.name}</span>
              <span className="breadcrumb-sep">/</span>
              <span className="breadcrumb-class">{currentClass?.name}</span>
            </div>
            <select
              className="role-select topbar-class-select"
              aria-label="Switch active class"
              value={currentClass.id}
              onChange={(e) => {
                setActiveClassId(e.target.value);
                setWorkspaceOpen(false);
              }}
            >
              {approvedMemberships.map((m) => (
                <option key={m.class_id} value={m.class_id}>
                  {m.classes?.name} ({m.role})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-secondary topbar-class-action"
              onClick={() => {
                setModalMode('create');
                setModalFeedback({ type: '', text: '' });
                setShowClassModal(true);
              }}
            >
              + New or Join
            </button>
          </div>

          <div className="user-controls">
            {workspaceOpen && (
              <button
                type="button"
                className="btn-secondary workspace-back"
                onClick={() => setWorkspaceOpen(false)}
              >
                ← Hub
              </button>
            )}
            <span>
              <strong>{profile?.full_name}</strong> ({role})
            </span>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => supabase.auth.signOut()}
            >
              Sign Out
            </button>
          </div>
        </header>

        <main className="content-body">
          {dataLoading && (
            <p style={{ color: 'var(--text-muted)', marginBottom: '1rem' }}>
              Syncing class data...
            </p>
          )}
<UrgentBroadcastBanner
            classId={currentClass?.id}
            classNameLabel={currentClass?.name}
            currentUserId={profile?.id}
            userRole={role}
          />
          {!workspaceOpen ? (
            <section className="hub-screen" aria-label="SYNNEX workspace hub">
              <div className="hub-heading">
                <span className="eyebrow">YOUR CLASS, CONNECTED</span>
                <h1>Welcome to your space.</h1>
                <p>Choose a workspace to continue with {currentClass?.name}.</p>
              </div>

              <div className="orbital-hub">
                <div className="hub-orbit hub-orbit-one" aria-hidden="true" />
                <div className="hub-orbit hub-orbit-two" aria-hidden="true" />
                <div className="hub-core" aria-label="SYNNEX Core">
                  <span className="core-mark">S</span>
                  <strong>SYNNEX</strong>
                  <small>CLASS CORE</small>
                </div>

                <div className="hub-bubbles">
                  <button type="button" className="hub-bubble bubble-announcements" onClick={() => { setActiveTab('announcements'); setWorkspaceOpen(true); }}>
                    <span className="bubble-index">01</span>
                    <strong>Announcements</strong>
                    <small>Official class updates</small>
                  </button>
                  <button type="button" className="hub-bubble bubble-discussions" onClick={() => { setActiveTab('discussions'); setWorkspaceOpen(true); }}>
                    <span className="bubble-index">02</span>
                    <strong>Class Discussions</strong>
                    <small>Questions &amp; replies</small>
                  </button>
                  <button type="button" className="hub-bubble bubble-deadlines" onClick={() => { setActiveTab('deadlines'); setWorkspaceOpen(true); }}>
                    <span className="bubble-index">03</span>
                    <strong>Academic Deadlines</strong>
                    <small>Keep dates in view</small>
                  </button>
                  <button type="button" className="hub-bubble bubble-resources" onClick={() => { setActiveTab('resources'); setWorkspaceOpen(true); }}>
                    <span className="bubble-index">04</span>
                    <strong>Notes &amp; Past Papers</strong>
                    <small>Shared study vault</small>
                  </button>
                  <button type="button" className="hub-bubble bubble-members" onClick={() => { setActiveTab('members'); setWorkspaceOpen(true); }}>
                    <span className="bubble-index">05</span>
                    <strong>Class Access &amp; Roles</strong>
                    <small>People &amp; permissions</small>
                  </button>
                  <button type="button" className="hub-bubble bubble-storage" onClick={() => { setActiveTab('resources'); setWorkspaceOpen(true); }}>
                    <span className="bubble-index">06</span>
                    <strong>Class Storage</strong>
                    <small>{usedMB} MB of 1 GB used</small>
                  </button>
                </div>
              </div>

              <div className="hub-footnote">
                <span className="status-pulse" />
                <span>{approvedMembers.length} approved class {approvedMembers.length === 1 ? 'member' : 'members'}</span>
                <span className="hub-footnote-divider">•</span>
                <span>{usedMB} MB / 1024 MB storage used</span>
              </div>

              <SynnexAIOrb classId={currentClass?.id} />
            </section>
          ) : (
            <>
          {/* ANNOUNCEMENTS */}
          {activeTab === 'announcements' && (
            <section>
              <div className="page-header">
                <h1 className="page-title">Class Announcements</h1>
                <p className="page-desc">
                  Private notices exclusively for {currentClass?.name}.
                </p>
              </div>

              {canModerate && (
                <form className="card form-grid" onSubmit={handlePostAnnouncement}>
                  <strong>Post Class Announcement</strong>
                  <input
                    className="input-field"
                    placeholder="Headline (e.g., Tomorrow’s lecture moved to Room 12)"
                    value={annTitle}
                    onChange={(e) => setAnnTitle(e.target.value)}
                  />
                  <textarea
                    className="textarea-field"
                    rows={3}
                    placeholder="Write clear details for your class..."
                    value={annBody}
                    onChange={(e) => setAnnBody(e.target.value)}
                  /><div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '10px 12px', borderRadius: '8px', border: '1px solid rgba(245, 158, 11, 0.35)', background: 'rgba(245, 158, 11, 0.08)' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.85rem', color: '#fcd34d', cursor: 'pointer', fontWeight: 500 }}>
              <input
                type="checkbox"
                checked={isUrgent}
                onChange={(e) => setIsUrgent(e.target.checked)}
              />
              Pin as Urgent Broadcast (Live Seen Counter)
            </label>

            {isUrgent && (
              <select
                value={expiryHours}
                onChange={(e) => setExpiryHours(Number(e.target.value))}
                style={{ padding: '4px 8px', borderRadius: '6px', background: '#0f172a', color: '#e2e8f0', border: '1px solid #334155', fontSize: '0.8rem' }}
              >
                <option value={6}>Auto-unpin in 6h</option>
                <option value={24}>Auto-unpin in 24h</option>
                <option value={48}>Auto-unpin in 48h</option>
              </select>
            )}
          </div>
                  <div>
                    <button type="submit" className="btn-primary">
                      Publish to Class
                    </button>
                  </div>
                </form>
              )}

              {announcements.length === 0 ? (
                <div className="card">
                  <p style={{ color: 'var(--text-muted)' }}>
                    No announcements posted in {currentClass?.name} yet.
                  </p>
                </div>
              ) : (
                announcements.map((item) => (
                  <div key={item.id} className="card">
                    <div className="card-header">
                      <div>
                        <span className="badge">{item.tag}</span>
                        <h3 style={{ marginTop: '0.45rem' }}>{item.title}</h3>
                      </div>
                      {canModerate && (
                        <button
                          type="button"
                          className="btn-danger"
                          onClick={async () => {
                            const { error } = await supabase
                              .from('announcements')
                              .delete()
                              .eq('id', item.id);
                            if (error) {
                              alert('Could not remove announcement: ' + error.message);
                              return;
                            }
                            loadClassData(currentClass.id);
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    <p style={{ color: 'var(--text-main)', marginTop: '0.35rem' }}>
                      {item.body}
                    </p>
                    <div className="card-meta">
                      Posted by {item.author_name} •{' '}
                      {new Date(item.created_at).toLocaleDateString()}
                    </div>
                  </div>
                ))
              )}
            </section>
          )}

          {/* CLASS DISCUSSIONS */}
          {activeTab === 'discussions' && (
            <section>
              <div className="page-header">
                <h1 className="page-title">Class Discussions</h1>
                <p className="page-desc">
                  Isolated Q&amp;A threads for {currentClass?.name}.
                </p>
              </div>

              <form className="card form-grid" onSubmit={handleCreateThread}>
                <strong>Start a Study Thread</strong>
                <input
                  className="input-field"
                  placeholder="Unit code or subject"
                  value={discUnit}
                  onChange={(e) => setDiscUnit(e.target.value)}
                />
                <textarea
                  className="textarea-field"
                  rows={2}
                  placeholder="Ask your classmates a question..."
                  value={discQuestion}
                  onChange={(e) => setDiscQuestion(e.target.value)}
                />
                <div>
                  <button type="submit" className="btn-primary">
                    Post Question
                  </button>
                </div>
              </form>

              {discussions.length === 0 ? (
                <div className="card">
                  <p style={{ color: 'var(--text-muted)' }}>
                    No study threads started in {currentClass?.name} yet.
                  </p>
                </div>
              ) : (
                discussions.map((thread) => (
                  <div key={thread.id} className="card">
                    <div className="card-header">
                      <div>
                        <span className="badge">{thread.unit}</span>
                        <h3 style={{ marginTop: '0.45rem' }}>{thread.question}</h3>
                      </div>
                      {canModerate && (
                        <button
                          type="button"
                          className="btn-danger"
                          onClick={async () => {
                            const { error } = await supabase
                              .from('discussions')
                              .delete()
                              .eq('id', thread.id);
                            if (error) {
                              alert('Could not delete thread: ' + error.message);
                              return;
                            }
                            loadClassData(currentClass.id);
                          }}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                    <div className="card-meta">Started by {thread.author_name}</div>

                    <div className="reply-list">
                      {thread.replies.map((rep) => (
                        <div key={rep.id} className="reply-item">
                          <strong>{rep.author_name}:</strong> {rep.text}
                        </div>
                      ))}
                      <div className="form-row" style={{ marginTop: '0.35rem' }}>
                        <input
                          className="input-field"
                          style={{ flex: 1 }}
                          placeholder="Write a reply..."
                          value={replyDrafts[thread.id] || ''}
                          onChange={(e) =>
                            setReplyDrafts({
                              ...replyDrafts,
                              [thread.id]: e.target.value,
                            })
                          }
                        />
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => handleAddReply(thread.id)}
                        >
                          Reply
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </section>
          )}

          {/* ACADEMIC DEADLINES */}
          {activeTab === 'deadlines' && (
            <section>
              <div className="page-header">
                <h1 className="page-title">Academic Deadlines</h1>
                <p className="page-desc">
                  CATs, assignments, and lab due dates for {currentClass?.name}.
                </p>
              </div>

              {canModerate && (
                <form className="card form-grid" onSubmit={handleAddDeadline}>
                  <strong>Add Class Deadline</strong>
                  <div className="form-row">
                    <input
                      className="input-field"
                      style={{ flex: 1 }}
                      placeholder="Unit name / code"
                      value={dlUnit}
                      onChange={(e) => setDlUnit(e.target.value)}
                    />
                    <select
                      className="role-select"
                      value={dlType}
                      onChange={(e) => setDlType(e.target.value)}
                    >
                      <option value="Assignment">Assignment</option>
                      <option value="Exam / CAT">Exam / CAT</option>
                      <option value="Lab Report">Lab Report</option>
                      <option value="Presentation">Presentation</option>
                    </select>
                    <input
                      type="date"
                      className="input-field"
                      style={{ width: 'auto' }}
                      value={dlDate}
                      onChange={(e) => setDlDate(e.target.value)}
                    />
                  </div>
                  <input
                    className="input-field"
                    placeholder="Deadline title"
                    value={dlTitle}
                    onChange={(e) => setDlTitle(e.target.value)}
                  />
                  <div>
                    <button type="submit" className="btn-primary">
                      Save Deadline
                    </button>
                  </div>
                </form>
              )}

              {deadlines.length === 0 ? (
                <div className="card">
                  <p style={{ color: 'var(--text-muted)' }}>
                    No upcoming deadlines recorded for {currentClass?.name} yet.
                  </p>
                </div>
              ) : (
                deadlines.map((dl) => (
                  <div key={dl.id} className="card">
                    <div className="card-header">
                      <div>
                        <span className="badge badge-warn">{dl.type}</span>{' '}
                        <span className="badge">{dl.unit}</span>
                        <h3 style={{ marginTop: '0.45rem' }}>{dl.title}</h3>
                      </div>
                      {canModerate && (
                        <button
                          type="button"
                          className="btn-danger"
                          onClick={async () => {
                            const { error } = await supabase
                              .from('deadlines')
                              .delete()
                              .eq('id', dl.id);
                            if (error) {
                              alert('Could not remove deadline: ' + error.message);
                              return;
                            }
                            loadClassData(currentClass.id);
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    <div className="card-meta">Due Date: {dl.due_date}</div>
                  </div>
                ))
              )}
            </section>
          )}

          {/* NOTES & PAST PAPERS */}
          {activeTab === 'resources' && (
            <section>
              <div className="page-header">
                <h1 className="page-title">Notes &amp; Past Papers</h1>
                <p className="page-desc">
                  Cloud 1 GB vault for {currentClass?.name} ({usedMB} MB / 1024 MB used). Video uploads blocked.
                </p>
              </div>

              <form className="card form-grid" onSubmit={handleUploadResource}>
                <strong>Upload Notes or Past Paper</strong>
                <input
                  className="input-field"
                  placeholder="Unit or subject name"
                  value={resUnit}
                  onChange={(e) => setResUnit(e.target.value)}
                />
                <input
                  type="file"
                  className="input-field"
                  accept=".pdf,.doc,.docx,.ppt,.pptx,.txt,.png,.jpg,.jpeg"
                  onChange={handleFileSelect}
                />
                {uploadError && <div className="error-banner">{uploadError}</div>}
                <div>
                  <button type="submit" className="btn-primary" disabled={uploading}>
                    {uploading ? 'Uploading to Vault...' : 'Upload to Class Vault'}
                  </button>
                </div>
              </form>

              {resources.length === 0 ? (
                <div className="card">
                  <p style={{ color: 'var(--text-muted)' }}>
                    No notes or past papers uploaded to {currentClass?.name} yet.
                  </p>
                </div>
              ) : (
                resources.map((res) => (
                  <div key={res.id} className="card">
                    <div className="card-header">
                      <div>
                        <span className="badge badge-ok">{res.file_type}</span>{' '}
                        <span className="badge">{res.unit}</span>
                        <h3 style={{ marginTop: '0.45rem' }}>{res.title}</h3>
                      </div>
                      <div className="form-row">
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => handleDownloadFile(res)}
                        >
                          Download
                        </button>
                        {canModerate && (
                          <button
                            type="button"
                            className="btn-danger"
                            onClick={() => handleDeleteResource(res)}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="card-meta">
                      Size: {res.size_mb} MB • Uploaded by {res.uploaded_by}
                    </div>
                  </div>
                ))
              )}
            </section>
          )}

          {/* CLASS ACCESS & ROLES */}
          {activeTab === 'members' && (
            <section>
              <div className="page-header">
                <h1 className="page-title">Class Access &amp; Roles</h1>
                <p className="page-desc">
                  Share your class invite code and manage the class hierarchy for {currentClass?.name}.
                </p>
              </div>

              <div className="card">
                <strong>Class Hierarchy &amp; Invite Code</strong>
                <p style={{ marginTop: '0.5rem', fontSize: '0.9rem' }}>
                  <strong>{currentInstitution?.name}</strong> →{' '}
                  <strong>{currentDepartment?.name}</strong> →{' '}
                  <strong>{currentClass?.name}</strong>
                </p>
                <p style={{ marginTop: '0.5rem', fontSize: '0.9rem' }}>
                  Class Invite Code:{' '}
                  <span className="badge" style={{ fontSize: '0.88rem' }}>
                    {currentClass?.invite_code}
                  </span>
                </p>
              </div>

              {canModerate && (
                <div className="card">
                  <strong style={{ display: 'block', marginBottom: '0.75rem' }}>
                    Pending Student Requests ({pendingMembers.length})
                  </strong>
                  {pendingMembers.length === 0 ? (
                    <p style={{ color: 'var(--text-muted)', fontSize: '0.88rem' }}>
                      No pending student requests for {currentClass?.name}.
                    </p>
                  ) : (
                    pendingMembers.map((req) => (
                      <div
                        key={req.id}
                        className="form-row"
                        style={{
                          justifyContent: 'space-between',
                          padding: '0.6rem 0',
                          borderTop: '1px solid var(--border-subtle)',
                        }}
                      >
                        <div>
                          <strong>{req.profiles?.full_name}</strong>{' '}
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                            ({req.profiles?.email})
                          </span>
                        </div>
                        <div className="form-row">
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => handleApproveMember(req.id)}
                          >
                            Approve Student
                          </button>
                          <button
                            type="button"
                            className="btn-danger"
                            onClick={() => handleRemoveMember(req.id)}
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              <div className="card">
                <strong style={{ display: 'block', marginBottom: '0.75rem' }}>
                  Class Roster ({sortedRoster.length})
                </strong>
                {sortedRoster.map((member) => {
                  const isTargetFounder = member.role === 'Founder';
                  const isTargetLeader =
                    isTargetFounder ||
                    member.role === 'Class Representative' ||
                    member.role === 'Assistant Class Representative';

                  const canChangeRole =
                    isClassRep &&
                    !isTargetFounder &&
                    member.user_id !== session.user.id;

                  const canRemoveTarget =
                    member.user_id !== session.user.id &&
                    !isTargetFounder &&
                    (isClassRep || (isAssistantRep && !isTargetLeader));

                  const badgeClass =
                    member.role === 'Founder' ||
                    member.role === 'Class Representative'
                      ? 'badge badge-ok'
                      : member.role === 'Assistant Class Representative'
                      ? 'badge badge-warn'
                      : 'badge';

                  return (
                    <div
                      key={member.id}
                      className="form-row"
                      style={{
                        justifyContent: 'space-between',
                        padding: '0.6rem 0',
                        borderTop: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div>
                        <strong>{member.profiles?.full_name}</strong>{' '}
                        <span
                          style={{
                            color: 'var(--text-muted)',
                            fontSize: '0.84rem',
                          }}
                        >
                          ({member.profiles?.email})
                        </span>
                      </div>
                      <div className="form-row">
                        {canChangeRole ? (
                          <select
                            className="role-select"
                            value={member.role}
                            onChange={(e) =>
                              handleRoleChange(member.id, e.target.value)
                            }
                          >
                            <option value="Student">Student</option>
                            <option value="Assistant Class Representative">
                              Assistant Class Representative
                            </option>
                            <option value="Class Representative">
                              Class Representative
                            </option>
                          </select>
                        ) : (
                          <span className={badgeClass}>{member.role}</span>
                        )}

                        {canRemoveTarget && (
                          <button
                            type="button"
                            className="btn-danger"
                            onClick={() => handleRemoveMember(member.id)}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
            </>
          )}
        </main>

        <footer className="py-4 text-center text-xs text-slate-400">
          Created by Sora
        </footer>
      </div>

      {/* Create / Join Class Modal */}
      {showClassModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowClassModal(false)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <h3>Create or Join a Class</h3>
              <button
                type="button"
                className="btn-danger"
                onClick={() => setShowClassModal(false)}
              >
                Close
              </button>
            </div>

            <div className="auth-tabs">
              <button
                type="button"
                className={`auth-tab ${modalMode === 'create' ? 'active' : ''}`}
                onClick={() => {
                  setModalMode('create');
                  setModalFeedback({ type: '', text: '' });
                }}
              >
                Create New Class
              </button>
              <button
                type="button"
                className={`auth-tab ${modalMode === 'join' ? 'active' : ''}`}
                onClick={() => {
                  setModalMode('join');
                  setModalFeedback({ type: '', text: '' });
                }}
              >
                Join with Invite Code
              </button>
            </div>

            {modalFeedback.text && (
              <div
                className={
                  modalFeedback.type === 'error'
                    ? 'error-banner'
                    : 'success-banner'
                }
                style={{ marginBottom: '0.85rem' }}
              >
                {modalFeedback.text}
              </div>
            )}

            {modalMode === 'create' ? (
              <form className="form-grid" onSubmit={handleCreateClassModal}>
                <input
                  className="input-field"
                  placeholder="1. University / College Name"
                  value={modalInst}
                  onChange={(e) => setModalInst(e.target.value)}
                />
                <input
                  className="input-field"
                  placeholder="2. Department Name"
                  value={modalDept}
                  onChange={(e) => setModalDept(e.target.value)}
                />
                <input
                  className="input-field"
                  placeholder="3. Class Name"
                  value={modalClass}
                  onChange={(e) => setModalClass(e.target.value)}
                />
                <input
                  className="input-field"
                  placeholder="Unique Invite Code"
                  value={modalCode}
                  onChange={(e) => setModalCode(e.target.value)}
                />
                <button type="submit" className="btn-primary">
                  Launch Isolated Class (1 GB Vault)
                </button>
              </form>
            ) : (
              <form className="form-grid" onSubmit={handleJoinClassModal}>
                <input
                  className="input-field"
                  placeholder="Enter Class Invite Code"
                  value={modalJoinCode}
                  onChange={(e) => setModalJoinCode(e.target.value)}
                />
                <button type="submit" className="btn-primary">
                  Request Class Entry
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}