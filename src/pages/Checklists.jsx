import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { getUserDisplayName } from '@/lib/utils';
import { Link } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import { useCurrentUser } from '../components/hooks/useCurrentUser';
import PageHeader from '../components/shared/PageHeader';
import EmptyState from '../components/shared/EmptyState';
import StatusBadge from '../components/shared/StatusBadge';
import ChecklistItemRow from '../components/checklist/ChecklistItemRow';
import TrainingChecklistItemRow from '../components/checklist/TrainingChecklistItemRow';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { sanitizeForEmail } from '@/lib/sanitize';
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CheckSquare, Plus, Trash2, AlertCircle, Loader2, Clock, Search, History, Archive, ChevronDown, ChevronRight, Pencil } from 'lucide-react';
import ChecklistHistoryPanel from '../components/checklist/ChecklistHistoryPanel';
import TodaysChecklistsOverview from '../components/checklist/TodaysChecklistsOverview';

import { toast } from "sonner";
import moment from 'moment-timezone';
import { todayStr, getAppTimezone } from '@/lib/timezone';

const EMPTY_USE_FORM = {
  assigned_to_emails: [],
  assigned_to_names: [],
  assigned_teams: [],
  due_date: '',
  start_date: '',
  due_time: '21:00',
  visible_time: '',
  visible_day_offset: 0,
  visible_immediately: false,
  recurrence_type: 'once',
  recurrence_days_of_week: [],
  recurrence_day_of_month: undefined,
  recurrence_interval_months: undefined,
  trainee_email: '',
  trainee_name: '',
  trainer_emails: [],
  trainer_names: [],
};

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Whether a checklist should already be visible to its assignees, using the app timezone.
// Mirrors the checklistVisibility backend job, which flips hidden ones on later.
const isVisibleNow = ({ due_date, visible_time, visible_day_offset }) => {
  if (!due_date) return true;
  const tz = getAppTimezone();
  const visibleDate = moment.tz(due_date, 'YYYY-MM-DD', tz).subtract(visible_day_offset || 0, 'days').format('YYYY-MM-DD');
  const today = todayStr();
  if (visibleDate > today) return false;
  if (visibleDate < today) return true;
  if (!visible_time) return true;
  return moment().tz(tz).format('HH:mm') >= visible_time;
};

// Training checklist items store Shown/Proven as sub-objects; Read is derived at
// runtime from the trainee's SOP read records. This normalizes any shape (old
// boolean or new object) into the object form so the session can update safely.
const normalizeTrainingItem = (it) => ({
  ...it,
  shown: it.shown && typeof it.shown === 'object' ? it.shown : { checked: !!it.shown },
  proven: it.proven && typeof it.proven === 'object' ? it.proven : { checked: !!it.proven },
});

export default function Checklists() {
  const { user, loading: userLoading, canManage, isSuperAdmin, isAdmin, isManager, can } = useCurrentUser();
  const [activeChecklist, setActiveChecklist] = useState(null);
  const [items, setItems] = useState([]);
  const sessionRef = useRef(null);       // { template, completionId, items, touched } for the open checklist
  const saveChainRef = useRef(Promise.resolve());
  const noteTimerRef = useRef(null);
  const [canSubmitWithIncomplete, setCanSubmitWithIncomplete] = useState(false);
  const [useDialogOpen, setUseDialogOpen] = useState(false);
  const [templateToUse, setTemplateToUse] = useState(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [templateToDelete, setTemplateToDelete] = useState(null);
  const [historyChecklist, setHistoryChecklist] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [assignUserSearch, setAssignUserSearch] = useState('');
  const [useForm, setUseForm] = useState({ ...EMPTY_USE_FORM });
  const [traineeReadMap, setTraineeReadMap] = useState({});
  const queryClient = useQueryClient();

  // Fetch only the statuses the page actually uses. Spawned instances get marked
  // 'closed'/'archived' after their due time but are never deleted, so a plain
  // list() would hit its record cap and truncate active instances — making
  // checklists disappear for assigned users. Filter by status to skip the
  // accumulated stale records entirely.
  const { data: allTemplates = [], isLoading: isLoadingTemplates } = useQuery({
    queryKey: ['checklist-templates-all'],
    queryFn: async () => {
      const [active, published, drafts, pending, closed] = await Promise.all([
        base44.entities.ChecklistTemplate.filter({ status: 'active' }, '-updated_date', 500),
        base44.entities.ChecklistTemplate.filter({ status: 'published' }, '-updated_date', 500),
        base44.entities.ChecklistTemplate.filter({ status: 'draft' }, '-updated_date', 500),
        base44.entities.ChecklistTemplate.filter({ status: 'pending_approval' }, '-updated_date', 500),
        base44.entities.ChecklistTemplate.filter({ status: 'closed' }, '-updated_date', 500),
      ]);
      const seen = new Set();
      const combined = [];
      for (const arr of [active, published, drafts, pending, closed]) {
        for (const t of arr || []) {
          if (!seen.has(t.id)) { seen.add(t.id); combined.push(t); }
        }
      }
      return combined;
    },
  });

  const { data: recurringSchedules = [], isLoading: isLoadingRecurring } = useQuery({
    queryKey: ['recurring-checklists'],
    queryFn: () => base44.entities.RecurringChecklist.list('template_title', 200),
    enabled: canManage,
  });

  const { data: checklists = [] } = useQuery({
    queryKey: ['checklist-completions'],
    queryFn: () => base44.entities.ChecklistCompletion.list('-created_date', 1000),
  });

  const { data: teams = [] } = useQuery({
    queryKey: ['teams-list'],
    queryFn: () => base44.entities.Team.list('name', 200),
  });

  const { data: allUsersRaw = [] } = useQuery({
    queryKey: ['users-list'],
    queryFn: async () => {
      const res = await base44.functions.invoke('listUsers', {});
      return res.data?.users || [];
    },
    enabled: canManage,
  });

  // Admins/super_admins see all users; managers see only teammates (users on same teams)
  const allUsers = useMemo(() => {
    let scoped = allUsersRaw;
    if (!userLoading && isManager && !isAdmin && !isSuperAdmin) {
      const myTeams = teams.filter(t => t.member_emails?.includes(user?.email));
      if (myTeams.length === 0) scoped = allUsersRaw; // fallback: no teams configured yet
      else {
        const myTeamEmails = new Set(myTeams.flatMap(t => t.member_emails || []));
        const filtered = allUsersRaw.filter(u => myTeamEmails.has(u.email));
        scoped = filtered.length > 0 ? filtered : allUsersRaw;
      }
    }
    // Archived users can't be assigned to checklists
    return scoped.filter(u => !u.is_archived);
  }, [allUsersRaw, userLoading, isManager, isAdmin, isSuperAdmin, teams, user]);

  const myTeamIds = useMemo(() => {
    return teams
      .filter(team => team.member_emails?.includes(user?.email))
      .map(team => team.id);
  }, [teams, user]);

  const myTeamEmails = useMemo(() => {
    const myTeams = teams.filter(team => team.member_emails?.includes(user?.email));
    return new Set(myTeams.flatMap(team => team.member_emails || []));
  }, [teams, user]);

  const RECURRING_TYPES = ['daily','weekdays','specific_days','monthly','every_x_months','annually'];
  // Recurring "master" templates are published source records with no due date — they never
  // expire on their own and would show forever. They're replaced by daily spawned instances
  // (status 'active', with a due date) that disappear after their due time.
  const isRecurringMaster = (t) => t.status === 'published' && RECURRING_TYPES.includes(t.recurrence_type) && !t.due_date;

  // Templates the current user has already submitted (manually completed or edited)
  const mySubmittedTemplateIds = useMemo(() => {
    const ids = new Set();
    checklists.forEach(c => {
      if (c.checklist_template_id && (c.status === 'completed' || c.status === 'edited') &&
          (c.completed_by === user?.email || c.assigned_to_emails?.includes(user?.email))) {
        ids.add(c.checklist_template_id);
      }
    });
    return ids;
  }, [checklists, user]);

  // "My Checklists" - active/published checklists assigned to user or their teams.
  // Excludes submitted (manually completed) and auto-submitted (closed) checklists —
  // those appear in the "Archived Checklists" section instead.
  const myChecklists = useMemo(() => {
    return allTemplates.filter(t => {
      const assignedToMe = t.assigned_to_emails?.includes(user?.email);
      const assignedToMyTeam = t.assigned_teams?.some(teamId => teams.some(team => team.id === teamId && team.member_emails?.includes(user?.email)));
      if (!(assignedToMe || assignedToMyTeam)) return false;
      if (isRecurringMaster(t)) return false;
      if (t.status === 'active') return t.is_visible !== false;
      if (t.status === 'published') return t.is_visible !== false; // hidden until its visibility date/time
      return false; // closed (auto-submitted) checklists moved to Archived section
    }).filter(t => !mySubmittedTemplateIds.has(t.id));
  }, [allTemplates, user, teams, mySubmittedTemplateIds]);

  // "Completed" - checklists I submitted plus ones that were auto-submitted (closed) at their due time.
  // Built from my completion records so a finished checklist never disappears: submitting archives the
  // template and clears its assignees, so the template alone can no longer tell us it was mine.
  const completedChecklists = useMemo(() => {
    const byTemplate = new Map(allTemplates.map(t => [t.id, t]));
    const entries = new Map();
    // Newest completion per template wins (list is newest-first)
    checklists.forEach(c => {
      if (!c.checklist_template_id) return;
      if (c.status !== 'completed' && c.status !== 'edited') return;
      // Shared completions belong to every assignee, not just whoever submitted.
      const mine = c.completed_by === user?.email || c.assigned_to_emails?.includes(user?.email);
      if (!mine) return;
      if (entries.has(c.checklist_template_id)) return;
      const template = byTemplate.get(c.checklist_template_id) || {
        id: c.checklist_template_id,
        title: c.checklist_title || 'Checklist',
        items: c.completed_items || [],
        status: 'archived',
      };
      entries.set(c.checklist_template_id, { template, completion: c, autoSubmitted: false });
    });
    allTemplates.forEach(t => {
      if (t.status !== 'closed' || entries.has(t.id) || isRecurringMaster(t)) return;
      const assignedToMe = t.assigned_to_emails?.includes(user?.email);
      const assignedToMyTeam = t.assigned_teams?.some(teamId => teams.some(team => team.id === teamId && team.member_emails?.includes(user?.email)));
      if (assignedToMe || assignedToMyTeam) entries.set(t.id, { template: t, completion: null, autoSubmitted: true });
    });
    return [...entries.values()];
  }, [allTemplates, checklists, user, teams]);

  // Template checklists - only published templates with no assignments
  const templateChecklists = useMemo(() => {
    return allTemplates.filter(t =>
      t.status === 'published' &&
      (!t.assigned_to_emails || t.assigned_to_emails.length === 0) &&
      (!t.assigned_teams || t.assigned_teams.length === 0)
    );
  }, [allTemplates]);

  // Recurring checklists - from the dedicated RecurringChecklist entity (completely separate from My Checklists)
  const recurringChecklists = useMemo(() => {
    return recurringSchedules.filter(r => r.is_active !== false);
  }, [recurringSchedules]);

  // Team Checklists - checklists assigned to users or teams (for managers) or all assigned (for admins)
  const teamChecklists = useMemo(() => {
    if (!canManage) return [];
    const activeAssigned = allTemplates.filter(t =>
      !isRecurringMaster(t) &&
      ((t.assigned_to_emails && t.assigned_to_emails.length > 0) ||
       (t.assigned_teams && t.assigned_teams.length > 0)) &&
      ((t.status === 'active' && t.is_visible !== false) || t.status === 'published')
    );
    if (isAdmin || isSuperAdmin) return activeAssigned;
    // Managers: only checklists assigned to people on their teams
    const myTeamEmailSet = new Set(
      teams
        .filter(t => t.member_emails?.includes(user?.email))
        .flatMap(t => t.member_emails || [])
    );
    return activeAssigned.filter(t =>
      t.assigned_to_emails?.some(e => myTeamEmailSet.has(e)) ||
      t.assigned_teams?.some(tid => myTeamIds.includes(tid))
    );
  }, [allTemplates, canManage, isAdmin, isSuperAdmin, teams, user, myTeamIds]);

  const recurrenceLabel = (r) => {
    switch (r.recurrence_type) {
      case 'daily': return 'Repeats daily';
      case 'weekdays': return 'Repeats weekdays';
      case 'specific_days': {
        const dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
        const days = (r.recurrence_days_of_week || []).map(d => dayNames[d]).join(', ');
        return `Repeats on ${days || '—'}`;
      }
      case 'monthly': return `Repeats monthly on day ${r.recurrence_day_of_month || '—'}`;
      case 'every_x_months': return `Repeats every ${r.recurrence_interval_months || '?'} months${r.start_date ? ` starting ${r.start_date}` : ''}`;
      case 'annually': return r.start_date ? `Repeats annually on ${moment(r.start_date).format('MMM D')}` : 'Repeats annually';
      default: return r.recurrence_type;
    }
  };

  // Draft templates (status=draft): all visible to managers/admins/super_admins, otherwise only creator
  const draftTemplates = useMemo(() => {
    return allTemplates.filter(t => {
      if (t.status !== 'draft') return false;
      if (isManager || isAdmin || isSuperAdmin) return true;
      return t.created_by === user?.email;
    });
  }, [allTemplates, user, isManager, isAdmin, isSuperAdmin]);

  // Pending approval templates: managers see ones they submitted, admins/super_admins see all
  const pendingApprovalTemplates = useMemo(() => {
    return allTemplates.filter(t => {
      // New templates awaiting approval, plus live templates with an edit awaiting approval
      // (those stay published and visible until an admin approves the change).
      const hasPendingEdit = t.status === 'published' && t.pending_items?.length > 0;
      if (t.status !== 'pending_approval' && !hasPendingEdit) return false;
      if (isAdmin || isSuperAdmin) return true;
      if (isManager) return t.pending_submitted_by === user?.email || t.created_by === user?.email;
      return false;
    });
  }, [allTemplates, user, isManager, isAdmin, isSuperAdmin]);

  // Submit a draft for approval (managers) — sets status to pending_approval and emails admins
  const [sendBackTemplate, setSendBackTemplate] = useState(null);
  const [sendBackNote, setSendBackNote] = useState('');

  const sendBackTemplateMutation = useMutation({
    mutationFn: ({ template, note }) => base44.functions.invoke('approveContent', {
      type: 'checklist', id: template.id, action: 'send_back', note,
    }),
    onSuccess: () => {
      toast.success('Checklist sent back with notes');
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
      queryClient.invalidateQueries({ queryKey: ['pending-checklist-edits-dash'] });
      setSendBackTemplate(null);
      setSendBackNote('');
    },
    onError: (e) => toast.error('Could not send back the checklist: ' + (e?.message || 'unknown error')),
  });

  const submitForApprovalMutation = useMutation({
    mutationFn: async (template) => {
      await base44.entities.ChecklistTemplate.update(template.id, {
        status: 'pending_approval',
        pending_submitted_by: user?.email,
        pending_submitted_by_name: getUserDisplayName(user),
        pending_review_note: null,
        pending_reviewed_by_name: null,
      });
      // Get all admins/super_admins to notify
      const res = await base44.functions.invoke('listUsers', {});
      const admins = (res.data?.users || []).filter(u => u.role === 'admin' || u.role === 'super_admin');
      await Promise.all(admins.map(admin =>
        base44.integrations.Core.SendEmail({
          to: admin.email,
          subject: `Checklist Pending Approval: ${sanitizeForEmail(template.title)}`,
          body: `Hi ${getUserDisplayName(admin)},\n\n${getUserDisplayName(user)} has submitted the checklist template "${sanitizeForEmail(template.title)}" for approval.\n\nPlease log in and go to Checklists → Draft Checklists to review and approve or reject it.\n\nThanks!`
        }).catch(() => {})
      ));
    },
    onSuccess: () => {
      toast.success('Submitted for approval! Admins have been notified.');
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
    },
  });

  // Approve a pending template or edit (admins/super_admins). An edit request applies the
  // proposed items/description to the live template; a new template is simply published.
  const approveTemplateMutation = useMutation({
    mutationFn: async (template) => {
      await base44.functions.invoke('approveContent', {
        type: 'checklist', id: template.id, action: 'approve',
      });
    },
    onSuccess: () => {
      toast.success('Checklist approved and published!');
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
      queryClient.invalidateQueries({ queryKey: ['pending-checklist-edits-dash'] });
    },
  });

  // Reject a pending template (admins/super_admins) — sends back to draft.
  // Rejection email is sent server-side by approveContent (recipient validated against known users/invites).
  const rejectTemplateMutation = useMutation({
    mutationFn: async (template) => {
      await base44.functions.invoke('approveContent', {
        type: 'checklist', id: template.id, action: 'reject',
      });
    },
    onSuccess: () => {
      toast.success('Request rejected.');
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
      queryClient.invalidateQueries({ queryKey: ['pending-checklist-edits-dash'] });
    },
  });

  const isLoading = isLoadingTemplates || isLoadingRecurring;

  const submitMutation = useMutation({
    mutationFn: async (data) => {
      if (data.completionId) {
        // Update existing in-progress completion to completed (prevents orphaned duplicate records)
        return base44.entities.ChecklistCompletion.update(data.completionId, {
          completed_items: data.completed_items,
          completed_by: data.completed_by,
          completed_by_name: data.completed_by_name,
          status: 'completed',
          completion_date: data.completion_date,
        });
      }
      return base44.entities.ChecklistCompletion.create({
        checklist_template_id: data.checklist_template_id,
        checklist_title: data.checklist_title,
        recurring_checklist_id: data.recurring_checklist_id || null,
        completed_by: data.completed_by,
        completed_by_name: data.completed_by_name,
        completed_items: data.completed_items,
        completion_date: data.completion_date,
        status: 'completed',
        checklist_type: data.checklist_type || 'regular',
        trainee_email: data.trainee_email || null,
        trainee_name: data.trainee_name || null,
        trainer_emails: data.trainer_emails || [],
        trainer_names: data.trainer_names || [],
      });
    },
    onSuccess: async (completion, variables) => {
      toast.success('Checklist submitted!');
      clearSession();
      // The completion is saved, so refresh it right away: the checklist moves to "Completed" at once
      // and can't be reopened (which would start a duplicate completion).
      await queryClient.invalidateQueries({ queryKey: ['checklist-completions'] });
      // Finalizing archives the template and clears its assignees, so refresh templates only after it finishes.
      try {
        await base44.functions.invoke('finalizeChecklistAssignment', {
          checklist_template_id: variables.checklist_template_id,
          checklist_completion_id: completion.id
        });
      } catch { /* the template stays open until the next expiry sweep; the completion is already saved */ }
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-published'] });
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.ChecklistTemplate.delete(id),
    onSuccess: () => {
      toast.success('Checklist deleted!');
      setDeleteDialogOpen(false);
      setTemplateToDelete(null);
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
    },
  });

  const archiveMutation = useMutation({
    mutationFn: (id) => base44.entities.ChecklistTemplate.update(id, { status: 'archived', is_visible: false }),
    onSuccess: () => {
      toast.success('Checklist archived!');
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
    },
  });

  // Track whether the dialog was opened from a pure template (Assign) or an existing assigned record (Edit)
  const [isAssigningFromTemplate, setIsAssigningFromTemplate] = useState(false);

  const assignChecklistMutation = useMutation({
    mutationFn: async (data) => {
      if (isAssigningFromTemplate) {
        // 1. Always create a new active ChecklistTemplate instance (appears in "My Checklists")
        //    only if frequency is 'once' or the user wants an immediate instance
        const isRecurring = !!data.recurrence_type && data.recurrence_type !== 'once' && data.recurrence_type !== 'manual';
        await base44.entities.ChecklistTemplate.create({
          title: templateToUse.title,
          description: templateToUse.description,
          category: templateToUse.category,
          items: templateToUse.items,
          checklist_type: templateToUse.checklist_type || 'regular',
          trainee_email: data.trainee_email || null,
          trainee_name: data.trainee_name || null,
          trainer_emails: data.trainer_emails || [],
          trainer_names: data.trainer_names || [],
          assigned_to_emails: data.assigned_to_emails,
          assigned_to_names: data.assigned_to_names,
          assigned_teams: data.assigned_teams,
          due_date: isRecurring ? undefined : data.due_date, // recurring schedules spawn dated copies
          due_time: data.due_time || '21:00',
          recurrence_type: data.recurrence_type,
          recurrence_days_of_week: data.recurrence_days_of_week,
          recurrence_day_of_month: data.recurrence_day_of_month,
          recurrence_interval_months: data.recurrence_interval_months,
          status: 'published',
          visible_time: data.visible_time || null,
          visible_day_offset: data.visible_day_offset || 0,
          is_visible: isVisibleNow({
            due_date: isRecurring ? undefined : data.due_date,
            visible_time: data.visible_time,
            visible_day_offset: data.visible_day_offset,
          }),
        });

        // 2. If recurring, also create a RecurringChecklist schedule record (completely separate)
        if (isRecurring) {
          await base44.entities.RecurringChecklist.create({
            template_title: templateToUse.title,
            template_description: templateToUse.description,
            template_category: templateToUse.category,
            template_items: templateToUse.items,
            checklist_type: templateToUse.checklist_type || 'regular',
            trainee_email: data.trainee_email || null,
            trainee_name: data.trainee_name || null,
            trainer_emails: data.trainer_emails || [],
            trainer_names: data.trainer_names || [],
            assigned_to_emails: data.assigned_to_emails,
            assigned_to_names: data.assigned_to_names,
            assigned_teams: data.assigned_teams,
            due_time: data.due_time || '21:00',
            visible_time: data.visible_time || null,
            visible_day_offset: data.visible_day_offset || 0,
            recurrence_type: data.recurrence_type,
            recurrence_days_of_week: data.recurrence_days_of_week,
            recurrence_day_of_month: data.recurrence_day_of_month,
            recurrence_interval_months: data.recurrence_interval_months,
            start_date: data.start_date || null,
            is_active: true,
          });
          // Spawn today's instance now so the checklist shows immediately instead of
          // waiting up to an hour for the next scheduled run. Idempotent (dedups by
          // schedule + due date); same-day past-due times are skipped by the job itself.
          await base44.functions.invoke('checklistRecurrence', {}).catch(() => {});
        }
      } else {
        // Editing an existing RecurringChecklist schedule — only updates the schedule, never touches active instances
        await base44.entities.RecurringChecklist.update(templateToUse.id, {
          assigned_to_emails: data.assigned_to_emails,
          assigned_to_names: data.assigned_to_names,
          assigned_teams: data.assigned_teams,
          trainee_email: data.trainee_email || null,
          trainee_name: data.trainee_name || null,
          trainer_emails: data.trainer_emails || [],
          trainer_names: data.trainer_names || [],
          due_time: data.due_time || '21:00',
          visible_time: data.visible_time || null,
          visible_day_offset: data.visible_day_offset || 0,
          recurrence_type: data.recurrence_type,
          recurrence_days_of_week: data.recurrence_days_of_week,
          recurrence_day_of_month: data.recurrence_day_of_month,
          recurrence_interval_months: data.recurrence_interval_months,
          start_date: data.start_date || null,
          is_active: true,
        });
      }
    },
    onSuccess: () => {
      toast.success(isAssigningFromTemplate ? 'Checklist assigned!' : 'Recurring schedule updated!');
      setUseDialogOpen(false);
      setTemplateToUse(null);
      setUseForm({ ...EMPTY_USE_FORM });
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
      queryClient.invalidateQueries({ queryKey: ['recurring-checklists'] });
    },
  });

  // Expand a template's direct + team assignments into a flat list of assignee emails.
  // Stored on the shared ChecklistCompletion so RLS lets any assignee update it.
  const expandAssigneeEmails = (template) => {
    const emails = new Set(template.assigned_to_emails || []);
    for (const tid of template.assigned_teams || []) {
      const team = teams.find(t => t.id === tid);
      (team?.member_emails || []).forEach(e => emails.add(e));
    }
    return [...emails];
  };

  const startChecklist = async (template) => {
    // One shared in-progress completion per checklist: every assignee collaborates
    // on the same record, so different users can check off different items.
    const existingCompletions = await base44.entities.ChecklistCompletion.filter({
      checklist_template_id: template.id,
      status: 'in_progress',
    });

    const existingCompletion = existingCompletions?.[0];
    const assigneeEmails = expandAssigneeEmails(template);

    // Backfill assignee emails on older shared records that were created before this
    // field existed, so every assignee can update them. Only the record's owner
    // (or a manager) can do this — others simply open it read/write via RLS once set.
    if (existingCompletion && assigneeEmails.length > 0 &&
        (!existingCompletion.assigned_to_emails || existingCompletion.assigned_to_emails.length === 0) &&
        (existingCompletion.completed_by === user?.email || canManage)) {
      try {
        await base44.entities.ChecklistCompletion.update(existingCompletion.id, { assigned_to_emails: assigneeEmails });
        existingCompletion.assigned_to_emails = assigneeEmails;
      } catch { /* leave it; the owner can backfill later */ }
    }

    // Items (with their notes and photos) live in one place: the session. Every tap updates it
    // instantly; saving happens in the background (see scheduleSave).
    const isTraining = (template.checklist_type || 'regular') === 'training';
    let initialItems;
    if (isTraining) {
      const base = existingCompletion && existingCompletion.completed_items?.length > 0
        ? existingCompletion.completed_items
        : template.items;
      initialItems = base.map(it => normalizeTrainingItem({ ...it }));
    } else {
      initialItems = existingCompletion && existingCompletion.completed_items?.length > 0
        ? existingCompletion.completed_items
        : template.items.map(item => ({ ...item, checked: false }));
    }

    sessionRef.current = {
      template,
      completionId: existingCompletion?.id || null,
      items: initialItems,
      touched: new Set(), // indexes changed on this device; others' changes merge in from the server
    };
    const allDoneInit = isTraining
      ? initialItems.every(it => (!it.sop_id || false) && it.shown?.checked && it.proven?.checked)
      : initialItems.every(i => i.checked);
    prevAllCheckedRef.current = allDoneInit;
    setItems(initialItems);
    setActiveChecklist({ ...template, completionId: existingCompletion?.id });
    setCanSubmitWithIncomplete(!template.due_date && !template.due_time);

    // Training: derive each item's Read state from the trainee's SOP read records
    // (per current version), so it stays in sync as the trainee marks SOPs read.
    if (isTraining) {
      setTraineeReadMap({});
      const sopIds = (template.items || []).map(i => i.sop_id).filter(Boolean);
      if (template.trainee_email && sopIds.length > 0) {
        try {
          const [acks, sops] = await Promise.all([
            base44.entities.SOPAcknowledgement.filter({ user_email: template.trainee_email, sop_id: { $in: sopIds } }),
            base44.entities.SOP.filter({ id: { $in: sopIds } }),
          ]);
          const versionById = new Map((sops || []).map(s => [s.id, s.version || 1]));
          const map = {};
          for (const sid of sopIds) {
            const v = versionById.get(sid);
            map[sid] = (acks || []).some(a => a.sop_id === sid && a.version_number === v);
          }
          if (sessionRef.current && sessionRef.current.template === template) setTraineeReadMap(map);
        } catch { /* read states stay false */ }
      }
    }
  };

  // Called from Template Checklists — always creates a new record
  const handleAssignClick = (template) => {
    setTemplateToUse(template);
    setIsAssigningFromTemplate(true);
    setUseForm({ ...EMPTY_USE_FORM });
    setUseDialogOpen(true);
  };

  // Called from Actively Recurring Checklists — updates the RecurringChecklist schedule only
  const handleEditRecurring = (record) => {
    setTemplateToUse(record);
    setIsAssigningFromTemplate(false);
    const isImmediate = !record.visible_time && !record.visible_day_offset;
    setUseForm({
      assigned_to_emails: record.assigned_to_emails || [],
      assigned_to_names: record.assigned_to_names || [],
      assigned_teams: record.assigned_teams || [],
      due_date: '',
      start_date: record.start_date || '',
      due_time: record.due_time || '21:00',
      visible_time: record.visible_time || '',
      visible_day_offset: record.visible_day_offset || 0,
      visible_immediately: isImmediate,
      recurrence_type: record.recurrence_type || 'daily',
      recurrence_days_of_week: record.recurrence_days_of_week || [],
      recurrence_day_of_month: record.recurrence_day_of_month || undefined,
      recurrence_interval_months: record.recurrence_interval_months || undefined,
      trainee_email: record.trainee_email || '',
      trainee_name: record.trainee_name || '',
      trainer_emails: record.trainer_emails || [],
      trainer_names: record.trainer_names || [],
    });
    setUseDialogOpen(true);
  };

  const deleteRecurring = (record) => {
    base44.entities.RecurringChecklist.delete(record.id).then(() => {
      toast.success('Recurring schedule removed — existing assigned checklists are unchanged');
      queryClient.invalidateQueries({ queryKey: ['recurring-checklists'] });
    });
  };

  // ---- In-progress checklist: instant taps, one background save at a time ----------------
  // updateItem/updateNotes always build on session.items (never on a render's stale copy),
  // so a photo finishing upload or a fast second tap can't undo earlier changes.
  const updateItem = (index, updates) => {
    const session = sessionRef.current;
    if (!session) return;
    const item = session.items[index];
    const isChecking = updates.checked !== undefined ? updates.checked : item.checked;
    const justChecked = isChecking && !item.checked;
    const next = session.items.map((it, i) => i !== index ? it : {
      ...it,
      ...updates,
      checked: isChecking,
      checked_at: justChecked ? new Date().toISOString() : it.checked_at,
      checked_by_email: justChecked ? user?.email : it.checked_by_email,
      checked_by_name: justChecked ? getUserDisplayName(user) : it.checked_by_name,
    });
    session.items = next;
    session.touched.add(index);
    setItems(next);
    scheduleSave(session);
  };

  // Training items toggle Shown/Proven sub-objects (Read is derived, not toggled).
  const updateTrainingItem = (index, updates) => {
    const session = sessionRef.current;
    if (!session) return;
    const stamp = (checked) => checked
      ? { checked: true, checked_at: new Date().toISOString(), checked_by_email: user?.email, checked_by_name: getUserDisplayName(user) }
      : { checked: false };
    const next = session.items.map((it, i) => {
      if (i !== index) return it;
      const updated = { ...it };
      if (updates.shown !== undefined) updated.shown = stamp(updates.shown);
      if (updates.proven !== undefined) updated.proven = stamp(updates.proven);
      if (updates.photo_url !== undefined) updated.photo_url = updates.photo_url;
      return updated;
    });
    session.items = next;
    session.touched.add(index);
    setItems(next);
    scheduleSave(session);
  };

  const updateNotes = (index, value) => {
    const session = sessionRef.current;
    if (!session) return;
    session.items = session.items.map((it, i) => i === index ? { ...it, notes: value } : it);
    session.touched.add(index);
    setItems(session.items);
    // Typing saves after a short pause instead of on every keystroke.
    clearTimeout(noteTimerRef.current);
    noteTimerRef.current = setTimeout(() => scheduleSave(session), 700);
  };

  // Saves are queued one at a time, and taps made while a save runs collapse into a single
  // follow-up save. So there is never more than one request in flight, the first tap creates
  // the record exactly once, and the newest state is always what gets written last.
  const scheduleSave = (session = sessionRef.current) => {
    if (!session) return Promise.resolve();
    if (session.saveQueued) return saveChainRef.current;
    session.saveQueued = true;
    saveChainRef.current = saveChainRef.current
      .then(() => { session.saveQueued = false; return persistProgress(session); })
      .catch(error => console.error('Error saving checklist progress:', error));
    return saveChainRef.current;
  };

  const persistProgress = async (session) => {
    const { template } = session;
    if (!session.completionId) {
      const completion = await base44.entities.ChecklistCompletion.create({
        checklist_template_id: template.id,
        checklist_title: template.title,
        recurring_checklist_id: template.recurring_checklist_id || null,
        completed_by: user?.email,
        completed_by_name: getUserDisplayName(user),
        assigned_to_emails: expandAssigneeEmails(template),
        completed_items: session.items,
        completion_date: todayStr(),
        status: 'in_progress',
        checklist_type: template.checklist_type || 'regular',
        trainee_email: template.trainee_email || null,
        trainee_name: template.trainee_name || null,
        trainer_emails: template.trainer_emails || [],
        trainer_names: template.trainer_names || [],
      });
      session.completionId = completion.id;
      if (sessionRef.current === session) setActiveChecklist(prev => prev ? { ...prev, completionId: completion.id } : prev);
      return;
    }

    // Re-read so we don't reopen a checklist that was auto-submitted, and so teammates'
    // checks made elsewhere are kept.
    const server = await base44.entities.ChecklistCompletion.get(session.completionId);
    if (server.status !== 'in_progress') {
      if (sessionRef.current === session) {
        toast.info('This checklist was already submitted or closed.');
        clearSession();
        queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
      }
      return;
    }
    const merged = session.items.map((item, i) =>
      session.touched.has(i) ? item : (server.completed_items?.[i] || item)
    );
    await base44.entities.ChecklistCompletion.update(session.completionId, { completed_items: merged });

    // Show teammates' checks too, unless the user has already changed something since.
    if (sessionRef.current === session && !session.saveQueued) {
      session.items = merged;
      setItems(merged);
    }
  };

  const clearSession = () => {
    clearTimeout(noteTimerRef.current);
    sessionRef.current = null;
    setActiveChecklist(null);
    setItems([]);
    setTraineeReadMap({});
  };

  // Leaving the checklist never waits on the network; any unsaved change still gets written.
  const closeChecklist = () => {
    clearTimeout(noteTimerRef.current);
    scheduleSave();
    clearSession();
  };

  // Shared by Assign and Edit-schedule. Returns an error message, or null when valid.
  const validateUseForm = () => {
    if (templateToUse?.checklist_type === 'training') {
      if (!useForm.trainee_email) return 'Select a trainee.';
      if (!useForm.trainer_emails || useForm.trainer_emails.length === 0) return 'Select at least one trainer.';
      return null;
    }
    if (useForm.assigned_to_emails.length === 0 && useForm.assigned_teams.length === 0) {
      return 'Choose at least one user or team to assign this checklist to.';
    }
    const type = useForm.recurrence_type;
    if (type === 'specific_days' && !(useForm.recurrence_days_of_week || []).length) {
      return 'Choose at least one day of the week.';
    }
    if ((type === 'monthly' || type === 'every_x_months') && !useForm.recurrence_day_of_month && !useForm.start_date) {
      return 'Enter the day of the month (1-31).';
    }
    if ((type === 'every_x_months' || type === 'annually') && !useForm.start_date) {
      return 'A start date is required for this frequency.';
    }
    return null;
  };

  const submitChecklist = async () => {
    const session = sessionRef.current;
    if (!session || submittingRef.current) return;
    submittingRef.current = true;
    try {
      clearTimeout(noteTimerRef.current);
      await scheduleSave(session); // make sure the record exists and holds the latest items
      if (sessionRef.current !== session) return; // closed/auto-submitted meanwhile

      submitMutation.mutate({
        completionId: session.completionId,
        checklist_template_id: session.template.id,
        checklist_title: session.template.title,
        recurring_checklist_id: session.template.recurring_checklist_id || null,
        completed_by: user?.email,
        completed_by_name: getUserDisplayName(user),
        completed_items: session.items.map(item => ({
          ...item,
          notes: item.notes || '',
          photo_url: item.photo_url || ''
        })),
        completion_date: todayStr(),
        checklist_type: session.template.checklist_type || 'regular',
        trainee_email: session.template.trainee_email || null,
        trainee_name: session.template.trainee_name || null,
        trainer_emails: session.template.trainer_emails || [],
        trainer_names: session.template.trainer_names || [],
      });
    } finally {
      submittingRef.current = false;
    }
  };

  // Auto-submit only when items transition from "not all checked" → "all checked"
  const prevAllCheckedRef = useRef(false);
  const submittingRef = useRef(false);
  useEffect(() => {
    if (!activeChecklist || items.length === 0) return;
    const isTraining = (activeChecklist.checklist_type || 'regular') === 'training';
    const allChecked = isTraining
      ? items.every(it => (!it.sop_id || !!traineeReadMap[it.sop_id]) && it.shown?.checked && it.proven?.checked)
      : items.every(i => i.checked);
    if (allChecked && !prevAllCheckedRef.current && !submitMutation.isPending) {
      submitChecklist();
    }
    prevAllCheckedRef.current = allChecked;
  }, [items, activeChecklist, traineeReadMap]);

  if (activeChecklist) {
    const isTraining = (activeChecklist.checklist_type || 'regular') === 'training';
    const isTrainerOrManager = (activeChecklist.trainer_emails || []).includes(user?.email) || canManage;
    const allChecked = isTraining
      ? items.every(it => (!it.sop_id || !!traineeReadMap[it.sop_id]) && it.shown?.checked && it.proven?.checked)
      : items.every(i => i.checked);
    const notesByIndex = Object.fromEntries(items.map((it, i) => [i, it.notes || '']));
    return (
      <div className="max-w-2xl mx-auto">
        <Button variant="ghost" onClick={closeChecklist} className="mb-4 text-slate-600">
          ← Back to Checklists
        </Button>
        <Card className="border-0 shadow-sm">
          <CardContent className="p-6">
            <h2 className="text-xl font-bold text-slate-900 mb-1">{activeChecklist.title}</h2>
            {activeChecklist.description && <p className="text-sm text-slate-500 mb-6">{activeChecklist.description}</p>}
            {isTraining && (
              <div className="mb-4 p-3 bg-indigo-50 rounded-lg border border-indigo-100 text-sm text-indigo-700">
                Training checklist — Trainee: <strong>{activeChecklist.trainee_name || activeChecklist.trainee_email}</strong>.
                Each item needs <strong>Read</strong> (trainee marks the SOP read), <strong>Shown</strong>, and <strong>Proven</strong>.
              </div>
            )}

            <div className="space-y-3">
              {items.map((item, i) => isTraining ? (
                <TrainingChecklistItemRow
                  key={i}
                  item={item}
                  index={i}
                  notes={notesByIndex}
                  onNotesChange={updateNotes}
                  onItemUpdate={updateTrainingItem}
                  canMarkProven={isTrainerOrManager}
                  read={!!traineeReadMap[item.sop_id]}
                  traineeName={activeChecklist.trainee_name}
                />
              ) : (
                <ChecklistItemRow
                  key={i}
                  item={item}
                  index={i}
                  notes={notesByIndex}
                  onNotesChange={updateNotes}
                  onItemUpdate={updateItem}
                  canUndo={canManage}
                />
              ))}
            </div>

            <div className="mt-6 space-y-3">
              {submitMutation.isPending && (
                <div className="flex items-center gap-2 p-3 bg-emerald-50 border border-emerald-200 rounded-lg">
                  <Loader2 className="w-4 h-4 text-emerald-600 animate-spin" />
                  <p className="text-sm text-emerald-700">Submitting checklist...</p>
                </div>
              )}
              {!allChecked && (
                <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                  <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-amber-700">Checklist will auto-submit once all items are checked off.</p>
                </div>
              )}
              {canManage && (
                <div className="flex justify-end">
                  <Button
                    onClick={async () => {
                      const session = sessionRef.current;
                      if (!session) return;
                      try {
                        clearTimeout(noteTimerRef.current);
                        await scheduleSave(session);
                        let completionId = session.completionId;
                        if (completionId) {
                          // Update existing in-progress completion to edited (prevents orphaned duplicate)
                          await base44.entities.ChecklistCompletion.update(completionId, {
                            completed_items: session.items,
                            status: 'edited',
                            completion_date: todayStr(),
                          });
                        } else {
                          const completion = await base44.entities.ChecklistCompletion.create({
                            checklist_template_id: session.template.id,
                            checklist_title: session.template.title,
                            recurring_checklist_id: session.template.recurring_checklist_id || null,
                            completed_by: user.email,
                            completed_by_name: getUserDisplayName(user),
                            assigned_to_emails: expandAssigneeEmails(session.template),
                            completed_items: session.items,
                            completion_date: todayStr(),
                            status: 'edited'
                          });
                          completionId = completion.id;
                        }
                        await base44.functions.invoke('finalizeChecklistAssignment', {
                          checklist_template_id: session.template.id,
                          checklist_completion_id: completionId
                        }).catch(() => {});
                        toast.success('Checklist stopped and moved to history');
                        clearSession();
                        queryClient.invalidateQueries({ queryKey: ['checklist-templates-published'] });
                        queryClient.invalidateQueries({ queryKey: ['checklist-completions'] });
                        queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
                      } catch (error) {
                        console.error('Error stopping checklist:', error);
                        toast.error('Could not stop the checklist. Please try again.');
                      }
                    }}
                    variant="outline"
                    className="text-orange-600 hover:text-orange-700 hover:bg-orange-50"
                  >
                    Stop
                  </Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Checklists"
        description={canManage ? "Manage and assign checklists" : "Complete your assigned checklists"}
        actions={
          can('checklist.create') && (
            <Link to={createPageUrl('ChecklistEditor')}>
              <Button className="bg-indigo-600 hover:bg-indigo-700 gap-2">
                <Plus className="w-4 h-4" /> New Checklist
              </Button>
            </Link>
          )
        }
      />

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2].map(i => (
            <Card key={i} className="border-0 shadow-sm animate-pulse">
              <CardContent className="p-6"><div className="h-20 bg-slate-100 rounded" /></CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <div className="space-y-8">
          {/* Search Bar */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
            <Input
              placeholder="Search checklists..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10"
            />
          </div>

          {/* Today's Checklists — admin / super admin overview of every list assigned today */}
          {canManage && (
            <TodaysChecklistsOverview
              allTemplates={allTemplates}
              completions={checklists}
              teams={teams}
              scope={(isAdmin || isSuperAdmin) ? null : { teamIds: myTeamIds, emails: myTeamEmails }}
              scopeLabel={(isAdmin || isSuperAdmin) ? 'assigned today' : 'assigned to your teams today'}
              onOpen={(template, bucket) => {
                if (bucket === 'closed') {
                  setHistoryChecklist({ id: template.id, title: template.title, recurringId: template.recurring_checklist_id });
                } else {
                  startChecklist(template);
                }
              }}
            />
          )}

          {/* My Checklists - visible to all users */}
          <div>
            <h2 className="text-lg font-semibold text-slate-900 mb-4">My Checklists</h2>
            {myChecklists.filter(t => t.title.toLowerCase().includes(searchTerm.toLowerCase())).length === 0 ? (
              <EmptyState
                icon={CheckSquare}
                title="No checklists assigned"
                description="You don't have any checklists assigned"
              />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {myChecklists.filter(t => t.title.toLowerCase().includes(searchTerm.toLowerCase())).map(template => (
                  <Card
                    key={template.id}
                    className={`border-0 shadow-sm transition-shadow ${template.status === 'closed' ? 'opacity-60' : 'cursor-pointer hover:shadow-md'}`}
                    onClick={() => template.status === 'closed' ? setHistoryChecklist(template) : startChecklist(template)}
                  >
                    <CardContent className="p-6">
                      <div className="flex items-start justify-between mb-3">
                        <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center">
                          <CheckSquare className="w-5 h-5 text-emerald-600" />
                        </div>
                        {template.status === 'closed' ? (
                          <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full font-medium">Auto-submitted</span>
                        ) : (template.due_date && <StatusBadge status={template.recurrence_type} />)}
                      </div>
                      <h3 className="font-semibold text-slate-900 mb-2">{template.title}</h3>
                      {template.due_date && (
                        <div className="text-sm text-emerald-700 font-medium mb-2">
                          Due {template.due_date} at {template.due_time || '21:00'}
                        </div>
                      )}
                      {template.description && <p className="text-sm text-slate-500 mb-3">{template.description}</p>}
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <Clock className="w-3 h-3" />
                        {template.items?.length || 0} items
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>

          {/* Completed - submitted/auto-submitted, collapsed by default */}
          {completedChecklists.length > 0 && (
            <div>
              <button
                onClick={() => setShowArchived(!showArchived)}
                className="flex items-center gap-2 mb-4 text-lg font-semibold text-slate-700 hover:text-slate-900 transition-colors"
              >
                {showArchived ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
                <CheckSquare className="w-5 h-5" />
                Completed
                <span className="text-sm font-normal text-slate-400">({completedChecklists.length})</span>
              </button>
              {showArchived && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {completedChecklists.filter(({ template }) => (template.title || '').toLowerCase().includes(searchTerm.toLowerCase())).map(({ template, completion, autoSubmitted }) => (
                    <Card
                      key={template.id}
                      className="border-0 shadow-sm opacity-70 cursor-pointer hover:shadow-md hover:opacity-100 transition-all"
                      onClick={() => setHistoryChecklist(template)}
                    >
                      <CardContent className="p-6">
                        <div className="flex items-start justify-between mb-3">
                          <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center">
                            <Archive className="w-5 h-5 text-slate-500" />
                          </div>
                          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${autoSubmitted ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>
                            {autoSubmitted ? 'Auto-submitted' : 'Completed'}
                          </span>
                        </div>
                        <h3 className="font-semibold text-slate-900 mb-2">{template.title}</h3>
                        {template.due_date && (
                          <div className="text-sm text-slate-500 font-medium mb-2">
                            Due {template.due_date} at {template.due_time || '21:00'}
                          </div>
                        )}
                        {completion?.completion_date && (
                          <div className="text-xs text-slate-400 mb-2">
                            Completed on {completion.completion_date}
                          </div>
                        )}
                        <div className="flex items-center gap-2 text-xs text-slate-400">
                          <Clock className="w-3 h-3" />
                          {template.items?.length || 0} items
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Actively Recurring Checklists - managers and above */}
          {canManage && (
            <div>
              <h2 className="text-lg font-semibold text-slate-900 mb-4">Actively Recurring Checklists</h2>
              {recurringChecklists.filter(r => r.template_title.toLowerCase().includes(searchTerm.toLowerCase())).length === 0 ? (
                <p className="text-slate-500 text-sm">No recurring checklists</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {recurringChecklists.filter(r => r.template_title.toLowerCase().includes(searchTerm.toLowerCase())).map(schedule => (
                    <Card key={schedule.id} className="border-0 shadow-sm">
                      <CardContent className="p-6 cursor-pointer" onClick={() => setHistoryChecklist({ id: schedule.id, title: schedule.template_title, recurringId: schedule.id })}>
                        <div className="flex items-start justify-between mb-3">
                          <div className="w-10 h-10 rounded-xl bg-purple-100 flex items-center justify-center">
                            <CheckSquare className="w-5 h-5 text-purple-600" />
                          </div>
                          {schedule.recurrence_type && <StatusBadge status={schedule.recurrence_type} />}
                        </div>
                        <h3 className="font-semibold text-slate-900 mb-1">{schedule.template_title}</h3>
                        <p className="text-xs font-medium text-purple-600 mb-1">{recurrenceLabel(schedule)}</p>
                        {schedule.due_time && <p className="text-xs text-slate-400">Due by {schedule.due_time}</p>}
                        {schedule.visible_time && (
                          <p className="text-xs text-indigo-500 mb-1">
                            Visible from {schedule.visible_day_offset > 0 ? `${schedule.visible_day_offset}d before at ` : ''}{schedule.visible_time}
                          </p>
                        )}
                        {schedule.template_description && <p className="text-sm text-slate-500 mb-3">{schedule.template_description}</p>}
                        <div className="flex items-center gap-2 text-xs text-slate-400 mb-4">
                          <Clock className="w-3 h-3" />
                          {schedule.template_items?.length || 0} items
                        </div>
                        <div className="flex gap-2" onClick={e => e.stopPropagation()}>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-slate-600"
                            onClick={() => setHistoryChecklist({ id: schedule.id, title: schedule.template_title, recurringId: schedule.id })}
                          >
                            <History className="w-3.5 h-3.5 mr-1" /> History
                          </Button>
                          <Button
                            size="sm"
                            className="flex-1 bg-purple-600 hover:bg-purple-700"
                            onClick={() => handleEditRecurring(schedule)}
                          >
                            Edit
                          </Button>
                          {can('checklist.delete') && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-red-600 hover:text-red-700 hover:bg-red-50"
                              title="Remove this recurring schedule"
                              onClick={() => deleteRecurring(schedule)}
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Team Checklists - managers and above */}
          {canManage && (
            <div>
              <h2 className="text-lg font-semibold text-slate-900 mb-1">
                {isAdmin || isSuperAdmin ? 'All Assigned Checklists' : 'My Team\'s Checklists'}
              </h2>
              <p className="text-sm text-slate-500 mb-4">
                {isAdmin || isSuperAdmin
                  ? 'All currently active checklists assigned to staff'
                  : 'Active checklists assigned to members of your teams'}
              </p>
              {teamChecklists.filter(t => t.title.toLowerCase().includes(searchTerm.toLowerCase())).length === 0 ? (
                <p className="text-slate-500 text-sm">No assigned checklists</p>
              ) : (
                <div className="space-y-2">
                  {teamChecklists.filter(t => t.title.toLowerCase().includes(searchTerm.toLowerCase())).map(t => (
                    <Card key={t.id} className="border-0 shadow-sm cursor-pointer hover:shadow-md transition-shadow" onClick={() => setHistoryChecklist({ id: t.id, title: t.title, recurringId: t.recurring_checklist_id })}>
                      <CardContent className="p-4">
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex-1 min-w-0">
                            <p className="font-medium text-slate-900">{t.title}</p>
                            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1">
                              {t.due_date && (
                                <span className="text-xs text-slate-500">
                                  Due {t.due_date} at {t.due_time || '21:00'}
                                </span>
                              )}
                              {t.visible_time && (
                                <span className="text-xs text-indigo-600">
                                  Visible from {t.visible_time}
                                </span>
                              )}
                              <span className={`text-xs font-medium ${t.is_visible ? 'text-emerald-600' : 'text-amber-600'}`}>
                                {t.is_visible ? '● Visible' : '● Hidden'}
                              </span>
                            </div>
                            {(t.assigned_to_names?.length > 0 || t.assigned_teams?.length > 0) && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {t.assigned_to_names?.map((name, i) => (
                                  <span key={i} className="text-xs bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full">{name}</span>
                                ))}
                                {t.assigned_teams?.map(tid => {
                                  const team = teams.find(tm => tm.id === tid);
                                  return team ? (
                                    <span key={tid} className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full">{team.name}</span>
                                  ) : null;
                                })}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <div className="flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5 text-slate-400" />
                              <span className="text-xs text-slate-400">{t.items?.length || 0} items</span>
                            </div>
                            <span className="text-xs text-indigo-500 flex items-center gap-1"><History className="w-3 h-3" /> View history</span>
                          </div>
                        </div>
                        <div className="flex gap-2 mt-3" onClick={e => e.stopPropagation()}>
                          <Link to={createPageUrl('ChecklistEditor') + `?id=${t.id}`}>
                            <Button size="sm" variant="outline" className="text-slate-600">
                              <Pencil className="w-3.5 h-3.5 mr-1" /> Edit
                            </Button>
                          </Link>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-amber-600 hover:text-amber-700 hover:bg-amber-50 border-amber-200"
                            disabled={archiveMutation.isPending}
                            onClick={() => archiveMutation.mutate(t.id)}
                          >
                            <Archive className="w-3.5 h-3.5 mr-1" /> Archive
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Template Checklists - managers and above */}
          {canManage && (
            <div>
              <h2 className="text-lg font-semibold text-slate-900 mb-4">Template Checklists</h2>
              {templateChecklists.filter(t => t.title.toLowerCase().includes(searchTerm.toLowerCase())).length === 0 ? (
                <p className="text-slate-500 text-sm">No template checklists</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {templateChecklists.filter(t => t.title.toLowerCase().includes(searchTerm.toLowerCase())).map(template => (
                    <Card key={template.id} className="border-0 shadow-sm">
                      <CardContent className="p-6">
                        <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center mb-3">
                          <CheckSquare className="w-5 h-5 text-blue-600" />
                        </div>
                        <h3 className="font-semibold text-slate-900 mb-1">{template.title}</h3>
                        {template.description && <p className="text-sm text-slate-500 mb-3">{template.description}</p>}
                        <div className="flex items-center gap-2 text-xs text-slate-400 mb-4">
                          <Clock className="w-3 h-3" />
                          {template.items?.length || 0} items
                        </div>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            className="flex-1 bg-blue-600 hover:bg-blue-700"
                            onClick={() => handleAssignClick(template)}
                          >
                            Assign
                          </Button>
                          <Link to={createPageUrl('ChecklistEditor') + `?id=${template.id}`}>
                            <Button variant="outline" size="sm">Edit</Button>
                          </Link>
                          {can('checklist.delete') && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-red-600 hover:text-red-700 hover:bg-red-50"
                              onClick={() => {
                                setTemplateToDelete(template);
                                setDeleteDialogOpen(true);
                              }}
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Draft Checklists - managers and above */}
          {canManage && (draftTemplates.length > 0 || pendingApprovalTemplates.length > 0) && (
            <div>
              <h2 className="text-lg font-semibold text-slate-900 mb-1">Draft Checklists</h2>
              <p className="text-sm text-slate-500 mb-4">
                {isAdmin || isSuperAdmin
                  ? 'Review drafts and pending approvals before they appear in Template Checklists'
                  : 'Submit drafts for admin approval to make them available as templates'}
              </p>

              {/* Pending Approval sub-section */}
              {pendingApprovalTemplates.length > 0 && (
                <div className="mb-4">
                  <h3 className="text-sm font-semibold text-amber-700 mb-2 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-amber-500 inline-block" />
                    Pending Approval ({pendingApprovalTemplates.length})
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {pendingApprovalTemplates.map(t => (
                      <Card key={t.id} className="border border-amber-200 shadow-sm bg-amber-50">
                        <CardContent className="p-4">
                          <p className="font-medium text-sm text-slate-800">{t.title}</p>
                          {(t.pending_items?.length > 0) ? (
                            <>
                              <p className="text-xs font-medium text-amber-800 mb-1">Edit request · live version stays active until approved</p>
                              <p className="text-xs text-slate-500 mb-1">{t.items?.length} items now → {t.pending_items.length} proposed</p>
                              {t.pending_change_summary && <p className="text-xs text-slate-600 mb-1 italic">"{t.pending_change_summary}"</p>}
                            </>
                          ) : (
                            <p className="text-xs text-slate-500 mb-1">{t.items?.length} items</p>
                          )}
                          {t.pending_submitted_by_name && (
                            <p className="text-xs text-amber-700 mb-3">Submitted by {t.pending_submitted_by_name}</p>
                          )}
                          <div className="flex gap-1.5 flex-wrap">
                            {can('checklist.publish') && (
                              <>
                                <Button
                                  size="sm"
                                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                                  disabled={approveTemplateMutation.isPending}
                                  onClick={() => approveTemplateMutation.mutate(t)}
                                >
                                  Approve
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="text-red-600 border-red-300 hover:bg-red-50"
                                  disabled={rejectTemplateMutation.isPending}
                                  onClick={() => rejectTemplateMutation.mutate(t)}
                                >
                                  Reject
                                </Button>
                              </>
                            )}
                            <Link to={createPageUrl('ChecklistEditor') + `?id=${t.id}`}>
                              <Button variant="ghost" size="sm" className="text-slate-600">View</Button>
                            </Link>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </div>
              )}

              {/* Draft sub-section */}
              {draftTemplates.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold text-slate-500 mb-2 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-slate-400 inline-block" />
                    Drafts ({draftTemplates.length})
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {draftTemplates.filter(t => t.title.toLowerCase().includes(searchTerm.toLowerCase())).map(t => (
                      <Card key={t.id} className="border-0 shadow-sm">
                        <CardContent className="p-4">
                          <p className="font-medium text-sm text-slate-800">{t.title}</p>
                          <p className="text-xs text-slate-400 mb-3">{t.items?.length} items · draft</p>
                          <div className="flex gap-1.5 flex-wrap">
                            {isManager && !isAdmin && !isSuperAdmin && (
                              <Button
                                size="sm"
                                className="bg-indigo-600 hover:bg-indigo-700"
                                disabled={submitForApprovalMutation.isPending}
                                onClick={() => submitForApprovalMutation.mutate(t)}
                              >
                                Submit for Approval
                              </Button>
                            )}
                            {can('checklist.publish') && (
                              <Button
                                size="sm"
                                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                                disabled={approveTemplateMutation.isPending}
                                onClick={() => approveTemplateMutation.mutate(t)}
                              >
                                Publish
                              </Button>
                            )}
                            {can('checklist.send_back') && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-red-600 border-red-300 hover:bg-red-50"
                                onClick={() => { setSendBackTemplate(t); setSendBackNote(''); }}
                              >
                                Send Back
                              </Button>
                            )}
                            <Link to={createPageUrl('ChecklistEditor') + `?id=${t.id}`}>
                              <Button variant="ghost" size="sm" className="text-slate-600">Edit</Button>
                            </Link>
                            {can('checklist.delete') && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-red-600 hover:text-red-700 hover:bg-red-50"
                                onClick={() => { setTemplateToDelete(t); setDeleteDialogOpen(true); }}
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            )}
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Assignment Dialog */}
      <Dialog open={useDialogOpen} onOpenChange={setUseDialogOpen}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{isAssigningFromTemplate ? 'Assign' : 'Edit'} "{isAssigningFromTemplate ? templateToUse?.title : templateToUse?.template_title}"</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {templateToUse?.checklist_type === 'training' ? (
              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="text-sm font-medium text-slate-900 block mb-1">Trainee <span className="text-red-500">*</span></label>
                  <Select value={useForm.trainee_email} onValueChange={v => {
                    const u = allUsers.find(x => x.email === v);
                    setUseForm({ ...useForm, trainee_email: v, trainee_name: u ? getUserDisplayName(u) : '' });
                  }}>
                    <SelectTrigger><SelectValue placeholder="Select the trainee" /></SelectTrigger>
                    <SelectContent>
                      {allUsers.map(u => <SelectItem key={u.id} value={u.email}>{getUserDisplayName(u)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-slate-900 block mb-1">Trainers <span className="text-red-500">*</span></label>
                  <div className="relative mb-1">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                    <Input placeholder="Search users..." value={assignUserSearch} onChange={e => setAssignUserSearch(e.target.value)} className="pl-7 h-8 text-sm" />
                  </div>
                  <div className="flex flex-col gap-1 overflow-y-auto p-2 bg-slate-50 rounded-lg border border-slate-200" style={{ maxHeight: '140px' }}>
                    {allUsers.filter(u => (u.full_name || u.email).toLowerCase().includes(assignUserSearch.toLowerCase())).map(u => {
                      const checked = useForm.trainer_emails.includes(u.email);
                      return (
                        <label key={u.id} className="flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" checked={checked} onChange={e => setUseForm(prev => {
                            const emails = e.target.checked ? [...prev.trainer_emails, u.email] : prev.trainer_emails.filter(x => x !== u.email);
                            const names = emails.map(x => { const y = allUsers.find(z => z.email === x); return y ? getUserDisplayName(y) : x; });
                            return { ...prev, trainer_emails: emails, trainer_names: names };
                          })} className="w-4 h-4 rounded border-slate-300" />
                          <span className="text-sm text-slate-700">{u.full_name || u.email}</span>
                        </label>
                      );
                    })}
                  </div>
                  {useForm.trainer_emails.length > 0 && <p className="text-xs text-slate-500">{useForm.trainer_emails.length} trainer(s)</p>}
                  <p className="text-xs text-indigo-700">Each item needs Read (trainee), Shown (any assignee), and Proven (a trainer). The trainee + trainers become the assignees.</p>
                </div>
              </div>
            ) : (
            <>
            {/* Assign Users */}
            <div>
              <label className="text-sm font-medium text-slate-900 block mb-2">Assign to Users and/or Teams <span className="text-red-500">*</span></label>
              <div className="relative mb-1">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                <Input placeholder="Search users..." value={assignUserSearch} onChange={e => setAssignUserSearch(e.target.value)} className="pl-7 h-8 text-sm" />
              </div>
              <div className="flex flex-col gap-1 overflow-y-auto p-2 bg-slate-50 rounded-lg border border-slate-200" style={{ maxHeight: '108px' }}>
                {allUsers.filter(u => (u.full_name || u.email).toLowerCase().includes(assignUserSearch.toLowerCase())).map(u => (
                  <label key={u.id} className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useForm.assigned_to_emails.includes(u.email)}
                      onChange={e => {
                        if (e.target.checked) {
                          setUseForm({
                            ...useForm,
                            assigned_to_emails: [...useForm.assigned_to_emails, u.email],
                            assigned_to_names: [...(useForm.assigned_to_names || []), getUserDisplayName(u)]
                          });
                        } else {
                          const idx = useForm.assigned_to_emails.indexOf(u.email);
                          setUseForm({
                            ...useForm,
                            assigned_to_emails: useForm.assigned_to_emails.filter(e => e !== u.email),
                            assigned_to_names: (useForm.assigned_to_names || []).filter((_, i) => i !== idx)
                          });
                        }
                      }}
                      className="w-4 h-4 rounded border-slate-300"
                    />
                    <span className="text-sm text-slate-700">{u.full_name || u.email}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Assign Teams */}
            <div>
              <label className="text-sm font-medium text-slate-900 block mb-2">Assign to Teams</label>
              <div className="max-h-32 overflow-y-auto space-y-2 p-2 bg-slate-50 rounded-lg border border-slate-200">
                {teams.map(t => (
                  <label key={t.id} className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useForm.assigned_teams.includes(t.id)}
                      onChange={e => {
                        if (e.target.checked) {
                          setUseForm({ ...useForm, assigned_teams: [...useForm.assigned_teams, t.id] });
                        } else {
                          setUseForm({ ...useForm, assigned_teams: useForm.assigned_teams.filter(id => id !== t.id) });
                        }
                      }}
                      className="w-4 h-4 rounded border-slate-300"
                    />
                    <span className="text-sm text-slate-700">{t.name}</span>
                  </label>
                ))}
              </div>
            </div>
            </>
            )}

            {templateToUse?.checklist_type !== 'training' && (
            <>
            {/* Due Date (one-time checklists only; recurring schedules use a start date below) */}
            {useForm.recurrence_type === 'once' && (
              <div className="space-y-2">
                <Label>Due Date (optional)</Label>
                <Input
                  type="date"
                  value={useForm.due_date}
                  onChange={(e) => setUseForm({ ...useForm, due_date: e.target.value })}
                />
              </div>
            )}

            {/* Due Time */}
            <div className="space-y-2">
              <Label>Due Time (defaults to 9:00 PM if not set)</Label>
              <Input
                type="time"
                value={useForm.due_time}
                onChange={(e) => setUseForm({ ...useForm, due_time: e.target.value })}
              />
            </div>

            {/* Recurrence */}
            <div className="space-y-2">
              <Label>Frequency</Label>
              <Select value={useForm.recurrence_type} onValueChange={(value) => setUseForm({ ...useForm, recurrence_type: value })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="once">Once</SelectItem>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="weekdays">Weekdays</SelectItem>
                  <SelectItem value="specific_days">Specific Days</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="every_x_months">Every X Months</SelectItem>
                  <SelectItem value="annually">Annually</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {useForm.recurrence_type === 'specific_days' && (
              <div className="space-y-2 bg-slate-50 p-4 rounded-lg border border-slate-200">
                <Label>On these days</Label>
                <div className="grid grid-cols-2 gap-2">
                  {DAY_NAMES.map((day, idx) => (
                    <label key={idx} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input
                        type="checkbox"
                        className="w-4 h-4 rounded border-slate-300"
                        checked={(useForm.recurrence_days_of_week || []).includes(idx)}
                        onChange={e => setUseForm(prev => ({
                          ...prev,
                          recurrence_days_of_week: e.target.checked
                            ? [...(prev.recurrence_days_of_week || []), idx]
                            : (prev.recurrence_days_of_week || []).filter(d => d !== idx)
                        }))}
                      />
                      {day}
                    </label>
                  ))}
                </div>
              </div>
            )}

            {useForm.recurrence_type === 'every_x_months' && (
              <div className="space-y-2">
                <Label>Every how many months</Label>
                <Input
                  type="number"
                  min="1"
                  value={useForm.recurrence_interval_months ?? ''}
                  onChange={(e) => setUseForm({ ...useForm, recurrence_interval_months: parseInt(e.target.value) || undefined })}
                />
              </div>
            )}

            {(useForm.recurrence_type === 'monthly' || useForm.recurrence_type === 'every_x_months') && (
              <div className="space-y-2">
                <Label>Day of month (1-31)</Label>
                <Input
                  type="number"
                  min="1"
                  max="31"
                  value={useForm.recurrence_day_of_month ?? ''}
                  onChange={(e) => setUseForm({ ...useForm, recurrence_day_of_month: parseInt(e.target.value) || undefined })}
                />
                <p className="text-xs text-slate-500">Days 29-31 fall on the last day of shorter months. Leave blank to use the start date's day.</p>
              </div>
            )}

            {useForm.recurrence_type !== 'once' && (
              <div className="space-y-2">
                <Label>
                  Start Date
                  {(useForm.recurrence_type === 'every_x_months' || useForm.recurrence_type === 'annually')
                    ? <span className="text-red-500"> *</span>
                    : ' (optional)'}
                </Label>
                <Input
                  type="date"
                  value={useForm.start_date || ''}
                  onChange={(e) => setUseForm({ ...useForm, start_date: e.target.value })}
                />
                <p className="text-xs text-slate-500">
                  {useForm.recurrence_type === 'annually'
                    ? 'The month and day of this date is when the checklist comes due each year.'
                    : useForm.recurrence_type === 'every_x_months'
                      ? 'The first occurrence. Later ones follow every X months from this month.'
                      : 'No checklists are created before this date.'}
                </p>
              </div>
            )}

            {/* Visibility Settings */}
            <div className="space-y-3">
              <Label>Visibility</Label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!useForm.visible_immediately}
                  onChange={e => setUseForm({ ...useForm, visible_immediately: e.target.checked, visible_time: e.target.checked ? '' : useForm.visible_time, visible_day_offset: e.target.checked ? 0 : useForm.visible_day_offset })}
                  className="w-4 h-4 rounded border-slate-300"
                />
                <span className="text-sm text-slate-700 font-medium">Immediately (visible as soon as assigned)</span>
              </label>

              {!useForm.visible_immediately && (
                <div className="space-y-3 pl-1">
                  <div className="space-y-2">
                    <Label className="text-xs text-slate-600">Days Before Due</Label>
                    <Select
                      value={String(useForm.visible_day_offset || 0)}
                      onValueChange={(v) => setUseForm({ ...useForm, visible_day_offset: parseInt(v) })}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="0">Same day as due (0 days before)</SelectItem>
                        <SelectItem value="1">1 day before</SelectItem>
                        <SelectItem value="2">2 days before</SelectItem>
                        <SelectItem value="3">3 days before</SelectItem>
                        <SelectItem value="4">4 days before</SelectItem>
                        <SelectItem value="5">5 days before</SelectItem>
                        <SelectItem value="6">6 days before</SelectItem>
                        <SelectItem value="7">7 days before (1 week)</SelectItem>
                        <SelectItem value="30">30 days before (1 month)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label className="text-xs text-slate-600">Time of Day</Label>
                    <Input
                      type="time"
                      value={useForm.visible_time}
                      onChange={(e) => setUseForm({ ...useForm, visible_time: e.target.value })}
                    />
                    <p className="text-xs text-slate-500">The time this checklist becomes visible on the visibility date.</p>
                  </div>
                </div>
              )}
            </div>
            </>
            )}

            {templateToUse?.checklist_type === 'training' && (
              <p className="text-xs text-slate-500">Training checklists have no due date or recurrence — they stay open until the trainee completes every item.</p>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setUseDialogOpen(false)}>Cancel</Button>
            <Button 
              onClick={() => {
                const error = validateUseForm();
                if (error) { toast.error(error); return; }
                const isTrainingAssign = templateToUse?.checklist_type === 'training';
                assignChecklistMutation.mutate({
                  assigned_to_emails: isTrainingAssign
                    ? [useForm.trainee_email, ...(useForm.trainer_emails || [])].filter(Boolean)
                    : useForm.assigned_to_emails,
                  assigned_to_names: isTrainingAssign
                    ? [useForm.trainee_name, ...(useForm.trainer_names || [])].filter(Boolean)
                    : (useForm.assigned_to_names || []),
                  assigned_teams: isTrainingAssign ? [] : useForm.assigned_teams,
                  trainee_email: isTrainingAssign ? useForm.trainee_email : null,
                  trainee_name: isTrainingAssign ? useForm.trainee_name : null,
                  trainer_emails: isTrainingAssign ? useForm.trainer_emails : [],
                  trainer_names: isTrainingAssign ? useForm.trainer_names : [],
                  due_date: isTrainingAssign ? undefined : (useForm.recurrence_type === 'once' ? (useForm.due_date || undefined) : undefined),
                  start_date: isTrainingAssign ? null : (useForm.recurrence_type === 'once' ? null : (useForm.start_date || null)),
                  due_time: isTrainingAssign ? null : (useForm.due_time || '21:00'),
                  visible_time: isTrainingAssign ? null : (useForm.visible_immediately ? null : (useForm.visible_time || null)),
                  visible_day_offset: isTrainingAssign ? 0 : (useForm.visible_immediately ? 0 : (useForm.visible_day_offset || 0)),
                  recurrence_type: isTrainingAssign ? 'once' : useForm.recurrence_type,
                  recurrence_days_of_week: useForm.recurrence_type === 'specific_days' ? useForm.recurrence_days_of_week : [],
                  recurrence_day_of_month: (useForm.recurrence_type === 'monthly' || useForm.recurrence_type === 'every_x_months') ? useForm.recurrence_day_of_month : undefined,
                  recurrence_interval_months: useForm.recurrence_type === 'every_x_months' ? useForm.recurrence_interval_months : undefined,
                  status: 'published'
                });
              }}
              disabled={assignChecklistMutation.isPending || (templateToUse?.checklist_type === 'training' ? (!useForm.trainee_email || useForm.trainer_emails.length === 0) : (useForm.assigned_to_emails.length === 0 && useForm.assigned_teams.length === 0))}
              className="bg-indigo-600 hover:bg-indigo-700 gap-2"
            >
              {assignChecklistMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {isAssigningFromTemplate ? 'Assign' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* History Panel */}
      <ChecklistHistoryPanel
        checklist={historyChecklist}
        onClose={() => setHistoryChecklist(null)}
      />

      {/* Send Back Dialog */}
      <Dialog open={!!sendBackTemplate} onOpenChange={(open) => { if (!open) { setSendBackTemplate(null); setSendBackNote(''); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send back "{sendBackTemplate?.title}"</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">
            The draft goes back to the manager who created it with your notes. The checklist stays unpublished until it's revised and approved.
          </p>
          <div className="space-y-2">
            <Label>Notes for the manager</Label>
            <Textarea
              value={sendBackNote}
              onChange={(e) => setSendBackNote(e.target.value)}
              placeholder="Explain what needs to be changed before this can be published..."
              rows={4}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setSendBackTemplate(null); setSendBackNote(''); }}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={!sendBackNote.trim() || sendBackTemplateMutation.isPending}
              onClick={() => sendBackTemplateMutation.mutate({ template: sendBackTemplate, note: sendBackNote })}
            >
              {sendBackTemplateMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Send Back
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Checklist Template</DialogTitle>
          </DialogHeader>
          <p className="text-slate-600">
            Are you sure you want to delete "<strong>{templateToDelete?.title}</strong>"? This action cannot be undone.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>Cancel</Button>
            <Button 
              variant="destructive" 
              onClick={() => deleteMutation.mutate(templateToDelete.id)}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}