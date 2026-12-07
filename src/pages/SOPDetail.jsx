import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Link, useSearchParams } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import { useCurrentUser } from '../components/hooks/useCurrentUser';
import StatusBadge from '../components/shared/StatusBadge';
import SOPQRCode from '../components/sop/SOPQRCode';
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import SOPChangeDiff from '../components/sop/SOPChangeDiff';
import SOPDocumentLink from '../components/sop/SOPDocumentLink';
import {
  ArrowLeft, Pencil, Tag, Clock, User, CheckCircle, History, Users, Loader2,
  ShieldAlert, CheckCircle2, XCircle, Video, AlertTriangle, UserCheck,
  CalendarCheck, CalendarClock, Wrench, BookOpen, PlayCircle, Link2, Archive, ArchiveRestore, Sparkles, CornerUpLeft
} from 'lucide-react';
import { toast } from "sonner";
import { formatDate, daysFromToday } from '@/lib/timezone';
import {
  sopBody, sanitizeHtml, pendingState, getPendingFields, isReAck, isAckOverdue, fetchLiveSops, isLive, manageSop,
} from '@/lib/sop';
import { isSafeUrl } from '@/lib/sanitize';

export default function SOPDetail() {
  // Router-aware so following a Related SOP link (same route, new ?id=) re-renders.
  const [searchParams] = useSearchParams();
  const id = searchParams.get('id');
  const { user, loading: userLoading, canManage, isAdmin, isSuperAdmin, isManager, can } = useCurrentUser();
  const displayName = (u) => (u?.first_name || u?.last_name) ? `${u?.first_name || ''} ${u?.last_name || ''}`.trim() : (u?.full_name || u?.email || 'Unknown');
  const canApprove = can('sop.approve');
  const queryClient = useQueryClient();

  const { data: sop, isLoading } = useQuery({
    queryKey: ['sop', id],
    queryFn: async () => {
      const list = await base44.entities.SOP.filter({ id });
      return list[0];
    },
    enabled: !!id,
  });

  // All acks for this SOP (all versions) — used for history log and status
  const { data: acknowledgements = [] } = useQuery({
    queryKey: ['ack', id],
    queryFn: () => base44.entities.SOPAcknowledgement.filter({ sop_id: id }),
    enabled: !!id && canManage,
  });

  const { data: myAcks = [] } = useQuery({
    queryKey: ['my-ack', id, user?.email],
    queryFn: () => base44.entities.SOPAcknowledgement.filter({ sop_id: id, user_email: user?.email }),
    enabled: !!id && !!user?.email,
  });

  const { data: allUsers = [] } = useQuery({
    queryKey: ['users-for-ack'],
    queryFn: () => base44.entities.User.list('first_name', 200),
    enabled: !!(id && sop?.requires_acknowledgement),
  });

  const { data: teams = [] } = useQuery({
    queryKey: ['teams'],
    queryFn: () => base44.entities.Team.list('name', 100),
    enabled: !!(id && sop?.requires_acknowledgement),
  });

  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectNote, setRejectNote] = useState('');
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [sendBackNote, setSendBackNote] = useState('');

  const { data: liveSops = [] } = useQuery({
    queryKey: ['sops-live'],
    queryFn: () => fetchLiveSops(500),
    enabled: !!sop?.related_sop_ids?.length,
  });

  // Latest version record — used for the "What's New" banner on republished SOPs (v2+).
  const { data: latestVersion } = useQuery({
    queryKey: ['sop-latest-version', id],
    queryFn: async () => {
      const list = await base44.entities.SOPVersion.filter({ sop_id: id }, '-version_number', 1);
      return list[0];
    },
    enabled: !!id,
  });

  // Approval runs server-side (approveContent): only admins can publish, and the server applies the edit.
  const approveMutation = useMutation({
    mutationFn: async ({ approve, note }) => {
      const res = await base44.functions.invoke('approveContent', {
        type: 'sop', id, action: approve ? 'approve' : 'reject', note: note || '',
      });
      return res?.data ?? res ?? {};
    },
    onSuccess: (res, { approve }) => {
      toast.success(approve ? `Approved and published as v${res.version}${res.requires_acknowledgement ? ' — staff will be asked to re-acknowledge' : ''}` : 'Changes requested — the manager has been asked to edit again');
      setRejectOpen(false);
      setRejectNote('');
      ['sop', 'sops', 'sops-all', 'sops-live', 'all-sops-dash', 'sop-versions', 'sops-pending-ack', 'sops-pending-ack-dash', 'ack']
        .forEach(k => queryClient.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => {
      toast.error(e?.message || 'Could not update the SOP');
      queryClient.invalidateQueries({ queryKey: ['sop', id] });
    },
  });

  const ackMutation = useMutation({
    mutationFn: () => base44.entities.SOPAcknowledgement.create({
      sop_id: id, sop_title: sop.title, version_number: sop.version,
      user_email: user.email, user_name: displayName(user),
      acknowledged_at: new Date().toISOString(),
    }),
    onSuccess: () => {
      toast.success('SOP acknowledged!');
      queryClient.invalidateQueries({ queryKey: ['my-ack'] });
      queryClient.invalidateQueries({ queryKey: ['ack'] });
      queryClient.invalidateQueries({ queryKey: ['sops-pending-ack'] });
      queryClient.invalidateQueries({ queryKey: ['sops-pending-ack-dash'] });
    },
  });

  // SOPs are never deleted: archiving hides them from staff; managers and above can still open them.
  const archiveMutation = useMutation({
    mutationFn: (archive) => archive ? manageSop('archive', { id }) : base44.entities.SOP.update(id, { status: 'draft' }),
    onSuccess: (_, archive) => {
      toast.success(archive ? 'SOP archived' : 'SOP restored as a draft');
      ['sop', 'sops', 'sops-all', 'sops-live', 'all-sops-dash', 'draft-sops', 'sops-pending-ack', 'sops-pending-ack-dash']
        .forEach(k => queryClient.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => toast.error('Could not update the SOP: ' + (e?.message || 'unknown error')),
  });

  // Publish a draft SOP directly (admin/super_admin).
  const publishDraftMutation = useMutation({
    mutationFn: () => manageSop('publish', { id }),
    onSuccess: (res) => {
      toast.success(`Published as v${res?.version || ''}`);
      ['sop', 'sops', 'sops-all', 'sops-live', 'all-sops-dash', 'draft-sops', 'sops-pending-ack', 'sops-pending-ack-dash']
        .forEach(k => queryClient.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => toast.error('Could not publish: ' + (e?.message || 'unknown error')),
  });

  // Send a draft SOP back to the creator with a note.
  const sendBackDraftMutation = useMutation({
    mutationFn: (note) => base44.functions.invoke('approveContent', {
      type: 'sop', id, action: 'send_back', note,
    }),
    onSuccess: () => {
      toast.success('SOP sent back with notes');
      setSendBackOpen(false);
      setSendBackNote('');
      ['sop', 'sops', 'sops-all', 'sops-live', 'all-sops-dash', 'draft-sops', 'sops-pending-ack', 'sops-pending-ack-dash']
        .forEach(k => queryClient.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => toast.error('Could not send back: ' + (e?.message || 'unknown error')),
  });

  const verifyMutation = useMutation({
    mutationFn: () => manageSop('verify', { id }),
    onSuccess: () => {
      toast.success('SOP verified! Next verification set for 90 days out.');
      queryClient.invalidateQueries({ queryKey: ['sop', id] });
      queryClient.invalidateQueries({ queryKey: ['sops'] });
    },
  });

  const postponeVerificationMutation = useMutation({
    mutationFn: () => manageSop('postpone', { id }),
    onSuccess: () => {
      toast.success('Verification postponed 90 days.');
      queryClient.invalidateQueries({ queryKey: ['sop', id] });
      queryClient.invalidateQueries({ queryKey: ['sops'] });
    },
  });

  if (isLoading || userLoading) {
    return <div className="flex items-center justify-center py-20"><div className="w-8 h-8 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin" /></div>;
  }

  // Staff can only open live SOPs (drafts and archived SOPs are for managers and above).
  if (!sop || (!canManage && !isLive(sop))) {
    return (
      <div className="text-center py-20">
        <p className="text-slate-500">SOP not found</p>
        <Link to={createPageUrl('SOPs')}><Button variant="ghost" className="mt-4">Back to SOPs</Button></Link>
      </div>
    );
  }

  const myCurrentAck = myAcks.find(a => a.version_number === sop.version);

  // Determine the scoped user pool for this SOP's acknowledgement requirement
  // If specific teams or individuals are assigned, use only those; otherwise all users
  const assignedEmails = sop.acknowledgement_assigned_emails || [];
  const assignedTeamIds = sop.acknowledgement_assigned_teams || [];
  const assignedTeamMemberEmails = assignedTeamIds.length > 0
    ? [...new Set(teams.filter(t => assignedTeamIds.includes(t.id)).flatMap(t => t.member_emails || []))]
    : [];
  const scopedEmails = assignedEmails.length > 0 || assignedTeamIds.length > 0
    ? [...new Set([...assignedEmails, ...assignedTeamMemberEmails])]
    : null; // null = all users

  const scopedUsers = scopedEmails
    ? allUsers.filter(u => scopedEmails.includes(u.email))
    : allUsers;

  // Is the current user in scope (should they see the ack prompt)?
  const isUserInScope = sop.requires_acknowledgement && (
    scopedEmails === null || scopedEmails.includes(user?.email)
  );

  // Current version status
  const currentAcks = acknowledgements.filter(a => a.version_number === sop?.version);
  const acknowledgedEmails = currentAcks.map(a => a.user_email);
  const acknowledged = scopedUsers.filter(u => acknowledgedEmails.includes(u.email));
  const notAcknowledged = scopedUsers.filter(u => !acknowledgedEmails.includes(u.email));

  // Full history log: all acks across all versions, sorted newest first
  const allAcksSorted = [...acknowledgements].sort((a, b) =>
    new Date(b.acknowledged_at) - new Date(a.acknowledged_at)
  );

  // Verification
  const verificationDaysLeft = sop.verification_due_date
    ? daysFromToday(sop.verification_due_date)
    : null;
  const verificationOverdue = verificationDaysLeft !== null && verificationDaysLeft < 0;
  const verificationSoon = verificationDaysLeft !== null && verificationDaysLeft <= 7 && verificationDaysLeft >= 0;

  // Can user verify? Must be manager/admin on an applicable team
  const applicableTeams = teams.filter(t => (sop.applicable_teams || []).includes(t.id));
  const userTeams = teams.filter(t => (t.member_emails || []).includes(user?.email));
  const isOnApplicableTeam = applicableTeams.length === 0 || userTeams.some(ut => (sop.applicable_teams || []).includes(ut.id));
  const canVerify = can('sop.verify') && isOnApplicableTeam && sop.status === 'published';
  // Verification is needed when the SOP has never been verified (initial) or reverification is due/overdue
  const needsVerification = !sop.last_verified_at || verificationOverdue || verificationSoon;

  // Display instructions (prefer structured field, fallback to legacy content)
  const displayInstructions = sopBody(sop);
  const pState = pendingState(sop);
  const pendingFields = getPendingFields(sop);
  const reAck = isReAck(myAcks, sop);
  const ackOverdue = isAckOverdue(sop);
  const relatedSops = (sop.related_sop_ids || []).map(rid => liveSops.find(x => x.id === rid)).filter(Boolean);

  const teamNames = applicableTeams.map(t => t.name);

  return (
    <div className="max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <Link to={createPageUrl('SOPs')}>
          <Button variant="ghost" className="gap-2 text-slate-600"><ArrowLeft className="w-4 h-4" /> Back to SOPs</Button>
        </Link>
        <div className="flex gap-2">
          {can('sop.verify') && (verificationOverdue || verificationSoon) && sop.status === 'published' && (
            <Button
              onClick={() => postponeVerificationMutation.mutate()}
              disabled={postponeVerificationMutation.isPending}
              variant="outline"
              className="gap-2 border-indigo-200 text-indigo-700 hover:bg-indigo-50"
              title="Push the verification due date out 90 days"
            >
              {postponeVerificationMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CalendarClock className="w-4 h-4" />}
              Postpone 90 Days
            </Button>
          )}
          {canVerify && needsVerification && (
            <Button
              onClick={() => verifyMutation.mutate()}
              disabled={verifyMutation.isPending}
              className={`gap-2 text-white ${
                verificationOverdue ? 'bg-red-600 hover:bg-red-700'
                  : verificationSoon ? 'bg-amber-600 hover:bg-amber-700'
                  : 'bg-indigo-600 hover:bg-indigo-700'
              }`}
            >
              {verifyMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              {!sop.last_verified_at ? 'Verify SOP' : 'Mark Verified'}
            </Button>
          )}
          {canManage && (
            <Link to={createPageUrl('SOPVersions') + `?id=${sop.id}`}>
              <Button variant="outline" className="gap-2"><History className="w-4 h-4" /> History</Button>
            </Link>
          )}
          {canApprove && sop.status === 'draft' && (
            <>
              <Button
                variant="outline"
                onClick={() => setSendBackOpen(true)}
                disabled={sendBackDraftMutation.isPending}
                className="gap-2 border-amber-300 text-amber-700 hover:bg-amber-50"
              >
                {sendBackDraftMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CornerUpLeft className="w-4 h-4" />}
                Return
              </Button>
              <Button
                onClick={() => publishDraftMutation.mutate()}
                disabled={publishDraftMutation.isPending}
                className="bg-emerald-600 hover:bg-emerald-700 gap-2"
              >
                {publishDraftMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                Publish
              </Button>
            </>
          )}
          {can('sop.archive') && (sop.status === 'archived' || sop.status === 'draft' || isLive(sop)) && (
            <Button
              variant="outline"
              className="gap-2"
              disabled={archiveMutation.isPending}
              onClick={() => archiveMutation.mutate(sop.status !== 'archived')}
            >
              {sop.status === 'archived' ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
              {sop.status === 'archived' ? 'Restore' : 'Archive'}
            </Button>
          )}
          <SOPQRCode sop={sop} />
          {(can('sop.update') || can('sop.submit_review')) && (
            <Link to={createPageUrl('SOPEditor') + `?id=${sop.id}`}>
              <Button variant="outline" className="gap-2"><Pencil className="w-4 h-4" /> Edit</Button>
            </Link>
          )}
        </div>
      </div>

      {/* Header Card */}
      <Card className="border-0 shadow-sm mb-4">
        <CardContent className="p-8">
          <div className="flex items-center gap-3 mb-3">
            <StatusBadge status={sop.status === 'pending_approval' ? 'published' : sop.status} />
            <span className="text-sm text-slate-400">Version {sop.version || 1}</span>
            {canManage && pState === 'submitted' && <span className="text-xs font-semibold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full">Edit pending review</span>}
            {canManage && pState === 'changes_requested' && <span className="text-xs font-semibold bg-red-100 text-red-700 px-2 py-0.5 rounded-full">Changes requested</span>}
          </div>

          <h1 className="text-3xl font-bold text-slate-900 tracking-tight mb-4">{sop.title}</h1>

          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-500 mb-4 pb-4 border-b border-slate-100">
            <div className="flex items-center gap-1.5"><Tag className="w-4 h-4" />{sop.category}</div>
            <div className="flex items-center gap-1.5"><Clock className="w-4 h-4" />Created {formatDate(sop.created_date)}</div>
            <div className="flex items-center gap-1.5"><Clock className="w-4 h-4" />Updated {formatDate(sop.updated_date)}</div>
            {sop.last_updated_by_name && <div className="flex items-center gap-1.5"><User className="w-4 h-4" />by {sop.last_updated_by_name}</div>}
            {teamNames.length > 0 && (
              <div className="flex items-center gap-1.5"><Users className="w-4 h-4" />{teamNames.join(', ')}</div>
            )}
            {sop.responsible_role && (
              <div className="flex items-center gap-1.5"><UserCheck className="w-4 h-4" />Responsible: {sop.responsible_role}</div>
            )}
          </div>

          {sop.tags?.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-4">
              {sop.tags.map(tag => (
                <span key={tag} className="px-3 py-1 rounded-full bg-slate-100 text-xs font-medium text-slate-600">{tag}</span>
              ))}
            </div>
          )}

          {sop.summary && (
            <div className="bg-indigo-50 rounded-xl p-4">
              <p className="text-sm font-medium text-indigo-700">{sop.summary}</p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* What's New banner — bright highlight of changes for v2+ */}
      {(sop.version || 1) >= 2 && latestVersion?.change_summary && (
        <div className="bg-gradient-to-r from-amber-300 to-yellow-200 rounded-xl p-4 mb-4 border-2 border-amber-400 shadow-sm">
          <div className="flex items-start gap-3">
            <Sparkles className="w-5 h-5 text-amber-900 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-bold text-amber-950">What's New in v{sop.version}</p>
              <p className="text-sm text-amber-900 mt-1">{latestVersion.change_summary}</p>
            </div>
          </div>
        </div>
      )}

      {sop.status === 'archived' && (
        <Card className="border-0 shadow-sm mb-4 border-l-4 border-l-slate-400">
          <CardContent className="p-4 flex items-center gap-2">
            <Archive className="w-4 h-4 text-slate-500" />
            <p className="text-sm text-slate-700">This SOP is archived and hidden from staff. {canApprove ? 'Restore it to bring it back as a draft.' : 'An admin can restore it.'}</p>
          </CardContent>
        </Card>
      )}

      {/* Verification Banner */}
      {(verificationOverdue || verificationSoon) && canVerify && (
        <Card className={`border-0 shadow-sm mb-4 border-l-4 ${verificationOverdue ? 'border-l-red-500' : 'border-l-amber-400'}`}>
          <CardContent className="p-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <CalendarCheck className={`w-5 h-5 ${verificationOverdue ? 'text-red-600' : 'text-amber-600'}`} />
              <p className={`text-sm font-semibold ${verificationOverdue ? 'text-red-800' : 'text-amber-800'}`}>
                {verificationOverdue
                  ? `Verification overdue by ${Math.abs(verificationDaysLeft)} day${Math.abs(verificationDaysLeft) !== 1 ? 's' : ''}!`
                  : `Verification due in ${verificationDaysLeft} day${verificationDaysLeft !== 1 ? 's' : ''}`}
              </p>
            </div>
            <Button onClick={() => verifyMutation.mutate()} disabled={verifyMutation.isPending} size="sm"
              className={verificationOverdue ? 'bg-red-600 hover:bg-red-700' : 'bg-amber-600 hover:bg-amber-700'}>
              {verifyMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              Mark Verified
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Verification info (non-urgent) */}
      {sop.verification_due_date && !verificationOverdue && !verificationSoon && canManage && (
        <Card className="border-0 shadow-sm mb-4">
          <CardContent className="p-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <CalendarCheck className="w-4 h-4 text-emerald-600" />
              <span>Next verification due: <strong>{formatDate(sop.verification_due_date)}</strong></span>
              {sop.last_verified_by_name && <span className="text-slate-400">· Last verified by {sop.last_verified_by_name}</span>}
            </div>
            {canVerify && (
              <Button variant="outline" size="sm" onClick={() => verifyMutation.mutate()} disabled={verifyMutation.isPending} className="gap-1">
                {verifyMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Verify Now
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {/* Pending edit — the live version shown below stays visible until an admin approves */}
      {pState === 'submitted' && canApprove && (
        <Card className="border-0 shadow-sm border-l-4 border-l-amber-500 mb-4">
          <CardContent className="p-6">
            <div className="flex items-start gap-3 mb-4">
              <ShieldAlert className="w-5 h-5 text-amber-600 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <p className="font-semibold text-amber-900">Pending edit awaiting your approval</p>
                <p className="text-sm text-amber-700">
                  Submitted by <strong>{sop.pending_submitted_by_name || 'a manager'}</strong>
                  {sop.pending_submitted_at ? ` on ${formatDate(sop.pending_submitted_at)}` : ''}
                  {sop.pending_change_summary ? ` — "${sop.pending_change_summary}"` : ''}
                </p>
                <p className="text-xs text-amber-700 mt-1">Staff keep seeing the current version (v{sop.version || 1}) until you approve. Approving publishes v{(sop.version || 1) + 1}.</p>
              </div>
            </div>
            <div className="bg-amber-50 rounded-lg p-4 mb-4">
              <SOPChangeDiff current={{ ...sop, instructions: sopBody(sop) }} proposed={pendingFields} />
            </div>
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setRejectOpen(true)} disabled={approveMutation.isPending} className="gap-2 border-red-200 text-red-700 hover:bg-red-50">
                <XCircle className="w-4 h-4" /> Request Changes
              </Button>
              <Button onClick={() => approveMutation.mutate({ approve: true })} disabled={approveMutation.isPending} className="bg-emerald-600 hover:bg-emerald-700 gap-2">
                {approveMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                Approve & Publish v{(sop.version || 1) + 1}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {pState === 'submitted' && !canApprove && canManage && (
        <Card className="border-0 shadow-sm border-l-4 border-l-amber-400 mb-4">
          <CardContent className="p-4 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-600" />
            <p className="text-sm text-amber-800">
              {sop.pending_submitted_by === user?.email ? 'Your edit is' : `An edit by ${sop.pending_submitted_by_name || 'another manager'} is`} awaiting admin approval. The version below stays live until it is approved.
            </p>
          </CardContent>
        </Card>
      )}

      {pState === 'changes_requested' && canManage && (
        <Card className="border-0 shadow-sm border-l-4 border-l-red-500 mb-4">
          <CardContent className="p-5">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-red-600 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <p className="font-semibold text-red-900">Changes requested{sop.pending_reviewed_by_name ? ` by ${sop.pending_reviewed_by_name}` : ''}</p>
                {sop.pending_review_note && <p className="text-sm text-red-800 mt-1 whitespace-pre-wrap">"{sop.pending_review_note}"</p>}
                <p className="text-xs text-red-700 mt-1">
                  {sop.pending_submitted_by === user?.email || !sop.pending_submitted_by
                    ? 'Edit and resubmit your changes. The current version stays live in the meantime.'
                    : `Waiting for ${sop.pending_submitted_by_name || 'the manager'} to edit and resubmit.`}
                </p>
              </div>
              {(sop.pending_submitted_by === user?.email || !sop.pending_submitted_by) && (
                <Link to={createPageUrl('SOPEditor') + `?id=${sop.id}`}>
                  <Button size="sm" className="bg-red-600 hover:bg-red-700 gap-1"><Pencil className="w-3.5 h-3.5" /> Edit &amp; resubmit</Button>
                </Link>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request changes</DialogTitle>
            <DialogDescription>The live version stays published. The manager will see your note and can edit and resubmit.</DialogDescription>
          </DialogHeader>
          <Textarea value={rejectNote} onChange={e => setRejectNote(e.target.value)} rows={4} placeholder="What needs to change before this can be approved?" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>Cancel</Button>
            <Button
              onClick={() => approveMutation.mutate({ approve: false, note: rejectNote.trim() })}
              disabled={approveMutation.isPending || !rejectNote.trim()}
              className="bg-red-600 hover:bg-red-700"
            >
              {approveMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null} Send back
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={sendBackOpen} onOpenChange={setSendBackOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Return this draft</DialogTitle>
            <DialogDescription>The draft will be sent back to the creator with your note so they can revise it.</DialogDescription>
          </DialogHeader>
          <Textarea value={sendBackNote} onChange={e => setSendBackNote(e.target.value)} rows={4} placeholder="What needs to change before this can be published?" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setSendBackOpen(false)}>Cancel</Button>
            <Button
              onClick={() => sendBackDraftMutation.mutate(sendBackNote.trim())}
              disabled={sendBackDraftMutation.isPending || !sendBackNote.trim()}
              className="bg-amber-600 hover:bg-amber-700"
            >
              {sendBackDraftMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <CornerUpLeft className="w-4 h-4 mr-2" />} Return to creator
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Purpose */}
      {sop.purpose && (
        <Card className="border-0 shadow-sm mb-4">
          <CardContent className="p-6">
            <h2 className="text-base font-semibold text-slate-800 mb-2 flex items-center gap-2"><BookOpen className="w-4 h-4 text-indigo-500" /> Purpose</h2>
            <p className="text-slate-700 text-sm leading-relaxed whitespace-pre-wrap">{sop.purpose}</p>
          </CardContent>
        </Card>
      )}

      {/* When it applies */}
      {sop.when_it_applies && (
        <Card className="border-0 shadow-sm mb-4">
          <CardContent className="p-6">
            <h2 className="text-base font-semibold text-slate-800 mb-2 flex items-center gap-2"><Tag className="w-4 h-4 text-slate-500" /> When It Applies</h2>
            <p className="text-slate-700 text-sm leading-relaxed whitespace-pre-wrap">{sop.when_it_applies}</p>
          </CardContent>
        </Card>
      )}

      {/* Required Tools */}
      {sop.required_tools && (
        <Card className="border-0 shadow-sm mb-4">
          <CardContent className="p-6">
            <h2 className="text-base font-semibold text-slate-800 mb-2 flex items-center gap-2"><Wrench className="w-4 h-4 text-slate-500" /> Required Tools / Materials</h2>
            <p className="text-slate-700 text-sm leading-relaxed whitespace-pre-wrap">{sop.required_tools}</p>
          </CardContent>
        </Card>
      )}

      {/* Warnings */}
      {sop.warnings && (
        <Card className="border-0 shadow-sm mb-4 border-l-4 border-l-amber-400">
          <CardContent className="p-6">
            <h2 className="text-base font-semibold text-amber-800 mb-2 flex items-center gap-2"><AlertTriangle className="w-4 h-4 text-amber-600" /> Warnings / Cautions</h2>
            <p className="text-amber-900 text-sm leading-relaxed whitespace-pre-wrap">{sop.warnings}</p>
          </CardContent>
        </Card>
      )}

      {/* Instructions */}
      <Card className="border-0 shadow-sm mb-4">
        <CardContent className="p-8">
          <h2 className="text-base font-semibold text-slate-800 mb-4 flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-indigo-500" /> Step-by-Step Instructions</h2>
          <div className="prose prose-slate max-w-none prose-headings:font-semibold prose-a:text-indigo-600"
            dangerouslySetInnerHTML={{ __html: displayInstructions ? sanitizeHtml(displayInstructions) : '<p class="text-slate-400 italic">No instructions added yet.</p>' }} />
        </CardContent>
      </Card>

      {/* Video */}
      {sop.video_url && (
        <Card className="border-0 shadow-sm mb-4">
          <CardContent className="p-6">
            <h2 className="text-base font-semibold text-slate-800 mb-3 flex items-center gap-2"><PlayCircle className="w-4 h-4 text-indigo-500" /> Training Video</h2>
            <a href={isSafeUrl(sop.video_url) ? sop.video_url : '#'} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-50 text-indigo-700 rounded-lg hover:bg-indigo-100 transition-colors text-sm font-medium">
              <Video className="w-4 h-4" /> Watch Video
            </a>
          </CardContent>
        </Card>
      )}

      {/* Document / Reference Material */}
      <SOPDocumentLink url={sop.document_url} />

      {relatedSops.length > 0 && (
        <Card className="border-0 shadow-sm mb-4">
          <CardContent className="p-6">
            <h2 className="text-base font-semibold text-slate-800 mb-3 flex items-center gap-2"><Link2 className="w-4 h-4 text-indigo-500" /> Related SOPs</h2>
            <div className="flex flex-wrap gap-2">
              {relatedSops.map(r => (
                <Link key={r.id} to={createPageUrl('SOPDetail') + `?id=${r.id}`}
                  className="px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-sm font-medium hover:bg-indigo-100">{r.title}</Link>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Mark as read — available to every user on every live SOP.
          Persists per user until the SOP is republished as a new version. */}
      {!!user && isLive(sop) && (
        <Card className="border-0 shadow-sm mb-4">
          <CardContent className="p-6">
            {!myCurrentAck ? (
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-semibold text-slate-900">
                    {reAck
                      ? `Updated to v${sop.version} — mark as read again`
                      : (isUserInScope ? 'Acknowledgement Required' : 'Mark as Read')}
                  </p>
                  <p className="text-sm text-slate-500">
                    {reAck
                      ? 'This SOP changed since you last read it. Read the new version and mark it as read.'
                      : (isUserInScope
                        ? 'Please confirm you have read and understood this SOP.'
                        : 'Mark this SOP as read. It stays checked off for you until the SOP changes.')}
                  </p>
                </div>
                <Button onClick={() => ackMutation.mutate()} disabled={ackMutation.isPending} className="bg-emerald-600 hover:bg-emerald-700 gap-2">
                  {ackMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                  {reAck ? 'Mark as Read' : "I've Read This"}
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <CheckCircle className="w-5 h-5 text-emerald-600" />
                <p className="text-sm font-medium text-emerald-700">
                  {isUserInScope
                    ? `You acknowledged this version on ${formatDate(myCurrentAck.acknowledged_at)}`
                    : `You marked this version as read on ${formatDate(myCurrentAck.acknowledged_at)}`}
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Manager: current version acknowledgement status */}
      {canManage && sop.requires_acknowledgement && scopedUsers.length > 0 && (
        <Card className="border-0 shadow-sm mb-4">
          <CardContent className="p-6">
            <div className="flex items-center gap-2 mb-4">
              <Users className="w-4 h-4 text-slate-600" />
              <p className="font-semibold text-slate-800">Acknowledgement Status — v{sop.version}</p>
              {ackOverdue && notAcknowledged.length > 0 && <span className="text-xs font-semibold bg-red-100 text-red-700 px-2 py-0.5 rounded-full">Overdue</span>}
              <span className="ml-auto text-xs text-slate-500">{acknowledged.length}/{scopedUsers.length} read</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {acknowledged.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wide mb-2 flex items-center gap-1"><CheckCircle className="w-3.5 h-3.5" /> Read ({acknowledged.length})</p>
                  <div className="space-y-1">
                    {acknowledged.map(u => {
                      const ack = currentAcks.find(a => a.user_email === u.email);
                      const userName = (u.first_name || u.last_name) ? `${u.first_name || ''} ${u.last_name || ''}`.trim() : (u.full_name || ack?.user_name || u.email);
                      return (
                        <div key={u.id} className="flex items-center justify-between px-3 py-1.5 bg-emerald-50 rounded-lg">
                          <span className="text-xs font-medium text-slate-700">{userName}</span>
                          {ack?.acknowledged_at && <span className="text-xs text-slate-400">{formatDate(ack.acknowledged_at)}</span>}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {notAcknowledged.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide mb-2 flex items-center gap-1"><XCircle className="w-3.5 h-3.5" /> Not Yet Read ({notAcknowledged.length})</p>
                  <div className="space-y-1">
                    {notAcknowledged.map(u => (
                      <div key={u.id} className="flex items-center px-3 py-1.5 bg-amber-50 rounded-lg">
                        <span className="text-xs font-medium text-slate-700">{(u.first_name || u.last_name) ? `${u.first_name || ''} ${u.last_name || ''}`.trim() : (u.full_name || u.email)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Full acknowledgement history log — all versions, indefinite, managers+ only */}
      {canManage && sop.requires_acknowledgement && allAcksSorted.length > 0 && (
        <Card className="border-0 shadow-sm mb-4">
          <CardContent className="p-6">
            <div className="flex items-center gap-2 mb-4">
              <History className="w-4 h-4 text-slate-500" />
              <p className="font-semibold text-slate-800">Acknowledgement History</p>
              <span className="ml-auto text-xs text-slate-400">{allAcksSorted.length} total</span>
            </div>
            <div className="space-y-1 max-h-64 overflow-y-auto">
              {allAcksSorted.map(ack => (
                <div key={ack.id} className="flex items-center justify-between px-3 py-1.5 bg-slate-50 rounded-lg">
                  <span className="text-xs font-medium text-slate-700">{ack.user_name || ack.user_email}</span>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-slate-400">v{ack.version_number}</span>
                    <span className="text-xs text-slate-400">{formatDate(ack.acknowledged_at)}</span>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}