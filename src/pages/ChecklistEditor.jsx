import React, { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { getUserDisplayName } from '@/lib/utils';
import { Link, useNavigate } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import { useCurrentUser } from '../components/hooks/useCurrentUser';
import PageHeader from '../components/shared/PageHeader';
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { ArrowLeft, Plus, Trash2, GripVertical, Save, Loader2, Clock } from 'lucide-react';
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd';
import { toast } from "sonner";

export default function ChecklistEditor() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, isSuperAdmin, isAdmin, isManager, canManage } = useCurrentUser();

  const [form, setForm] = useState({
    title: '', description: '', category: '', status: 'published', items: [],
    checklist_type: 'regular', trainee_email: '', trainee_name: '',
    trainer_emails: [], trainer_names: [],
  });
  const [selectedUsers, setSelectedUsers] = useState([]);
  const [selectedTeams, setSelectedTeams] = useState([]);

  const { data: existing } = useQuery({
    queryKey: ['checklist-edit', id],
    queryFn: async () => {
      const list = await base44.entities.ChecklistTemplate.filter({ id });
      return list[0];
    },
    enabled: !!id,
  });

  const { data: users = [] } = useQuery({
    queryKey: ['users-list'],
    queryFn: () => base44.entities.User.list('first_name', 200),
  });

  const { data: teams = [] } = useQuery({
    queryKey: ['teams-list'],
    queryFn: () => base44.entities.Team.list('name', 200),
  });

  const { data: sops = [] } = useQuery({
    queryKey: ['sops-list'],
    queryFn: () => base44.entities.SOP.filter({ status: 'published' }, '-updated_date', 200),
  });

  // Managers save new checklists and their own drafts directly; edits to a live (published)
  // checklist go to an admin for approval.
  const canDirectSave = isSuperAdmin || isAdmin || (isManager && (!id || (!!existing && existing.status !== 'published')));

  useEffect(() => {
    if (existing) {
      setForm({
        title: existing.title || '',
        description: existing.description || '',
        category: existing.category || '',
        status: existing.status || 'active',
        items: existing.items || [],
        checklist_type: existing.checklist_type || 'regular',
        trainee_email: existing.trainee_email || '',
        trainee_name: existing.trainee_name || '',
        trainer_emails: existing.trainer_emails || [],
        trainer_names: existing.trainer_names || [],
      });
    }
  }, [existing]);

  const saveMutation = useMutation({
    mutationFn: async (data) => {
      // _isPendingApproval is a UI flag only; never store it.
      const { _isPendingApproval, ...payload } = data;
      data = payload;
      if (id) return base44.entities.ChecklistTemplate.update(id, data);
      return base44.entities.ChecklistTemplate.create(data);
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['checklist-templates'] });
      queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
      queryClient.invalidateQueries({ queryKey: ['pending-checklist-edits-dash'] });
      if (variables._isPendingApproval) {
        toast.success('Edit submitted for admin approval');
      } else {
        toast.success(id ? 'Checklist updated' : 'Checklist created');
      }
      navigate(createPageUrl('Checklists'));
    },
  });

  const addItem = () => {
    setForm(prev => ({
      ...prev,
      items: [...prev.items, { label: '', order: prev.items.length }]
    }));
  };

  const updateItem = (index, field, value) => {
    setForm(prev => ({
      ...prev,
      items: prev.items.map((item, i) => i === index ? { ...item, [field]: value } : item)
    }));
  };

  const removeItem = (index) => {
    setForm(prev => ({
      ...prev,
      items: prev.items.filter((_, i) => i !== index).map((item, i) => ({ ...item, order: i }))
    }));
  };

  const onDragEnd = (result) => {
    if (!result.destination || result.destination.index === result.source.index) return;
    setForm(prev => {
      const items = Array.from(prev.items);
      const [moved] = items.splice(result.source.index, 1);
      items.splice(result.destination.index, 0, moved);
      return { ...prev, items: items.map((item, i) => ({ ...item, order: i })) };
    });
  };

  const handleSave = () => {
    if (!form.title?.trim()) {
      alert('Title is required');
      return;
    }

    if (form.checklist_type === 'training') {
      if (!form.trainee_email) { toast.error('Select a trainee for this training checklist.'); return; }
      if (!form.trainer_emails || form.trainer_emails.length === 0) { toast.error('Select at least one trainer.'); return; }
    }

    // Managers submitting edits to existing templates go through approval
    if (id && isManager && !canDirectSave) {
      if (!form.pending_change_summary?.trim()) {
        toast.error('Please add a summary of your changes before submitting.');
        return;
      }
      // The live checklist keeps its status (and stays visible and assignable) until an
      // admin approves; the proposed changes wait in the pending_* fields.
      const pendingData = {
        pending_items: form.items,
        pending_description: form.description,
        pending_change_summary: form.pending_change_summary.trim(),
        pending_submitted_by: user?.email,
        pending_submitted_by_name: getUserDisplayName(user),
        _isPendingApproval: true,
      };
      saveMutation.mutate(pendingData);
      return;
    }

    // Admins/super admins save directly
    // When editing an existing template, always preserve 'published' status so it stays in Template Checklists
    const data = {
      title: form.title,
      description: form.description,
      category: form.category,
      status: id && existing?.status === 'published' ? 'published' : (form.status || 'published'),
      items: form.items,
      checklist_type: form.checklist_type || 'regular',
    };
    if (form.checklist_type === 'training') {
      // A training checklist is assigned up front: one trainee + one or more trainers.
      data.trainee_email = form.trainee_email;
      data.trainee_name = form.trainee_name;
      data.trainer_emails = form.trainer_emails;
      data.trainer_names = form.trainer_names;
      data.assigned_to_emails = [form.trainee_email, ...form.trainer_emails].filter(Boolean);
      data.assigned_to_names = [form.trainee_name, ...form.trainer_names].filter(Boolean);
      data.assigned_teams = [];
    }
    saveMutation.mutate(data);
  };

  if (!id && !canManage) {
    return (
      <div className="text-center py-20">
        <p className="text-slate-500">You don't have permission to create checklists</p>
        <Link to={createPageUrl('Checklists')}><Button variant="ghost" className="mt-4">Back</Button></Link>
      </div>
    );
  }

  if (id && !canManage) {
    return (
      <div className="text-center py-20">
        <p className="text-slate-500">You don't have permission to edit checklists</p>
        <Link to={createPageUrl('Checklists')}><Button variant="ghost" className="mt-4">Back</Button></Link>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto">
      <Link to={createPageUrl('Checklists')}>
        <Button variant="ghost" className="gap-2 text-slate-600 mb-4"><ArrowLeft className="w-4 h-4" /> Back</Button>
      </Link>

      <PageHeader
        title={id ? 'Edit Checklist' : 'New Checklist'}
        description={id && isManager && !canDirectSave ? 'Your changes will be submitted for admin approval before going live.' : undefined}
        actions={canDirectSave && (existing?.status === 'pending_approval' || existing?.pending_items?.length > 0) && (
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="text-green-700 border-green-300 hover:bg-green-50"
              onClick={() => {
                base44.functions.invoke('approveContent', {
                  type: 'checklist', id, action: 'approve',
                }).then(() => {
                  queryClient.invalidateQueries({ queryKey: ['checklist-edit', id] });
                  queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
                  queryClient.invalidateQueries({ queryKey: ['pending-checklist-edits-dash'] });
                  toast.success(existing?.status === 'pending_approval' ? 'Checklist approved and published' : 'Changes approved and applied');
                  navigate(createPageUrl('Checklists'));
                });
              }}
            >
              {existing?.status === 'pending_approval' ? '✓ Approve' : '✓ Approve Changes'}
            </Button>
            <Button
              variant="outline"
              className="text-red-600 border-red-300 hover:bg-red-50"
              onClick={() => {
                base44.functions.invoke('approveContent', {
                  type: 'checklist', id, action: 'reject',
                }).then(() => {
                  queryClient.invalidateQueries({ queryKey: ['checklist-edit', id] });
                  queryClient.invalidateQueries({ queryKey: ['checklist-templates-all'] });
                  queryClient.invalidateQueries({ queryKey: ['pending-checklist-edits-dash'] });
                  toast.success(existing?.status === 'pending_approval' ? 'Checklist rejected' : 'Edit request rejected');
                  navigate(createPageUrl('Checklists'));
                });
              }}
            >
              ✗ Reject
            </Button>
          </div>
        )}
      />

      {canDirectSave && (existing?.pending_items?.length > 0) && (
        <Card className="border-2 border-indigo-300 shadow-sm mb-4">
          <CardContent className="p-4 space-y-2">
            <p className="text-sm font-semibold text-indigo-800">📋 Pending Edit Request</p>
            {existing.pending_submitted_by_name && <p className="text-xs text-indigo-700">Submitted by <strong>{existing.pending_submitted_by_name}</strong></p>}
            {existing.pending_change_summary && <p className="text-xs text-indigo-700">Summary: {existing.pending_change_summary}</p>}
            <p className="text-xs text-slate-500">Proposed items ({existing.pending_items?.length}):</p>
            <ul className="text-xs text-slate-700 space-y-0.5 pl-3">
              {existing.pending_items?.map((item, i) => <li key={i}>• {item.label}</li>)}
            </ul>
            {existing.pending_description && existing.pending_description !== existing.description && (
              <p className="text-xs text-slate-700">Proposed description: <em>{existing.pending_description}</em></p>
            )}
          </CardContent>
        </Card>
      )}

      <Card className="border-0 shadow-sm">
        <CardContent className="p-6 space-y-6">
          {/* First question: regular or training checklist */}
          <div className="space-y-2">
            <Label>Checklist Type</Label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setForm({ ...form, checklist_type: 'regular' })}
                className={`p-3 rounded-xl border text-left transition-colors ${form.checklist_type === 'training' ? 'border-slate-200 bg-white' : 'border-indigo-500 bg-indigo-50'}`}
              >
                <p className="font-medium text-slate-800 text-sm">Regular checklist</p>
                <p className="text-xs text-slate-500">Assignees check off each item.</p>
              </button>
              <button
                type="button"
                onClick={() => setForm({ ...form, checklist_type: 'training' })}
                className={`p-3 rounded-xl border text-left transition-colors ${form.checklist_type === 'training' ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 bg-white'}`}
              >
                <p className="font-medium text-slate-800 text-sm">Training checklist</p>
                <p className="text-xs text-slate-500">One trainee + trainers verify Read / Shown / Proven per item.</p>
              </button>
            </div>
          </div>

          {form.checklist_type === 'training' && (
            <div className="space-y-4 p-4 bg-indigo-50/50 rounded-xl border border-indigo-100">
              <div className="space-y-2">
                <Label>Trainee <span className="text-red-500">*</span></Label>
                <Select
                  value={form.trainee_email}
                  onValueChange={v => {
                    const u = users.find(x => x.email === v);
                    setForm({ ...form, trainee_email: v, trainee_name: u ? getUserDisplayName(u) : '' });
                  }}
                >
                  <SelectTrigger><SelectValue placeholder="Select the trainee" /></SelectTrigger>
                  <SelectContent>
                    {users.map(u => (
                      <SelectItem key={u.id} value={u.email}>{getUserDisplayName(u)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Trainers <span className="text-red-500">*</span></Label>
                <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto p-2 bg-white rounded-lg border border-slate-200">
                  {users.map(u => {
                    const checked = form.trainer_emails.includes(u.email);
                    return (
                      <label key={u.id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={c => setForm(prev => {
                            const emails = c ? [...prev.trainer_emails, u.email] : prev.trainer_emails.filter(e => e !== u.email);
                            const names = emails.map(e => { const x = users.find(y => y.email === e); return x ? getUserDisplayName(x) : e; });
                            return { ...prev, trainer_emails: emails, trainer_names: names };
                          })}
                        />
                        {getUserDisplayName(u)}
                      </label>
                    );
                  })}
                </div>
                {form.trainer_emails.length > 0 && <p className="text-sm text-slate-600">{form.trainer_emails.length} trainer(s)</p>}
              </div>
              <p className="text-xs text-indigo-700">
                Each item has three checks: <strong>Read</strong> (auto when the trainee marks its SOP read),{' '}
                <strong>Shown</strong> (any assignee), and <strong>Proven</strong> (a trainer). Items without an SOP skip the Read check.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Title</Label>
              <Input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="Checklist name" />
            </div>
            <div className="space-y-2">
              <Label>Category</Label>
              <Input value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} placeholder="e.g. Opening, Closing" />
            </div>
          </div>

          <div className="space-y-2">
            <Label>Description</Label>
            <Textarea value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="Brief description" rows={2} />
          </div>

          {/* Only show status selector when creating a new checklist, not editing a published template */}
          {!(id && existing?.status === 'published') && (
            <div className="space-y-2">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="published">Published (Template)</SelectItem>
                  <SelectItem value="draft">Draft</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {false && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Recurrence</Label>
                  <Select value={form.recurrence_type} onValueChange={v => setForm({ ...form, recurrence_type: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="once">Once</SelectItem>
                      <SelectItem value="daily">Daily</SelectItem>
                      <SelectItem value="weekdays">Weekdays</SelectItem>
                      <SelectItem value="specific_days">Specific Days</SelectItem>
                      <SelectItem value="monthly">Monthly</SelectItem>
                      <SelectItem value="every_x_months">Every X Months</SelectItem>
                      <SelectItem value="annually">Annually</SelectItem>
                      <SelectItem value="manual">Manual</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Due Date <span className="text-red-500">*</span></Label>
                  <Input
                    type="date"
                    value={form.due_date}
                    onChange={e => setForm({ ...form, due_date: e.target.value })}
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label className="flex items-center gap-2"><Clock className="w-4 h-4" /> Due Time</Label>
                  <Input
                    type="time"
                    value={form.due_time}
                    onChange={e => setForm({ ...form, due_time: e.target.value })}
                  />
                </div>
              </div>

              {form.recurrence_type === 'specific_days' && (
                <div className="space-y-2 bg-slate-50 p-4 rounded-lg border border-slate-200">
                  <Label>On these days</Label>
                  <div className="grid grid-cols-2 gap-2">
                    {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, idx) => (
                      <label key={idx} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={form.recurrence_days_of_week?.includes(idx)}
                          onCheckedChange={checked => {
                            setForm(prev => ({
                              ...prev,
                              recurrence_days_of_week: checked
                                ? [...(prev.recurrence_days_of_week || []), idx]
                                : (prev.recurrence_days_of_week || []).filter(d => d !== idx)
                            }));
                          }}
                        />
                        {day}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {form.recurrence_type === 'monthly' && (
                <div className="space-y-2 bg-slate-50 p-4 rounded-lg border border-slate-200">
                  <Label>On day of month</Label>
                  <Input type="number" min="1" max="31" value={form.recurrence_day_of_month} onChange={e => setForm({ ...form, recurrence_day_of_month: parseInt(e.target.value) || 1 })} />
                </div>
              )}

              {form.recurrence_type === 'every_x_months' && (
                <div className="space-y-2 bg-slate-50 p-4 rounded-lg border border-slate-200">
                  <Label>Repeat every X months</Label>
                  <Input type="number" min="1" value={form.recurrence_interval_months} onChange={e => setForm({ ...form, recurrence_interval_months: parseInt(e.target.value) || 1 })} />
                  <Label className="mt-4">On day of month</Label>
                  <Input type="number" min="1" max="31" value={form.recurrence_day_of_month} onChange={e => setForm({ ...form, recurrence_day_of_month: parseInt(e.target.value) || 1 })} />
                </div>
              )}

              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Assign to Users</Label>
                  <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto p-2 bg-slate-50 rounded-lg border border-slate-200">
                    {users.map(u => (
                      <label key={u.id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={selectedUsers.includes(u.email)}
                          onCheckedChange={checked => {
                            setSelectedUsers(checked
                              ? [...selectedUsers, u.email]
                              : selectedUsers.filter(e => e !== u.email)
                            );
                          }}
                        />
                        {u.full_name || u.email}
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>Assign to Teams</Label>
                  <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto p-2 bg-slate-50 rounded-lg border border-slate-200">
                    {teams.map(t => (
                      <label key={t.id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={selectedTeams.includes(t.id)}
                          onCheckedChange={checked => {
                            setSelectedTeams(checked
                              ? [...selectedTeams, t.id]
                              : selectedTeams.filter(id => id !== t.id)
                            );
                          }}
                        />
                        {t.name}
                      </label>
                    ))}
                  </div>
                </div>

                {selectedUsers.length > 0 && (
                  <div className="text-sm text-slate-600">Selected {selectedUsers.length} user(s)</div>
                )}
                {selectedTeams.length > 0 && (
                  <div className="text-sm text-slate-600">Selected {selectedTeams.length} team(s)</div>
                )}
              </div>
            </>
          )}

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Label>Checklist Items</Label>
              <Button type="button" variant="outline" size="sm" onClick={addItem} className="gap-1">
                <Plus className="w-3 h-3" /> Add Item
              </Button>
            </div>
            <DragDropContext onDragEnd={onDragEnd}>
              <Droppable droppableId="checklist-items">
                {(provided) => (
                  <div ref={provided.innerRef} {...provided.droppableProps}>
                    {form.items.map((item, i) => (
                      <Draggable key={i} draggableId={`item-${i}`} index={i}>
                        {(prov) => (
                          <div ref={prov.innerRef} {...prov.draggableProps} className="space-y-2 mb-3">
                            <div className="flex items-center gap-2">
                              <span {...prov.dragHandleProps} className="cursor-grab active:cursor-grabbing flex-shrink-0">
                                <GripVertical className="w-4 h-4 text-slate-400 hover:text-slate-600" />
                              </span>
                              <span className="text-xs text-slate-400 w-6">{i + 1}.</span>
                              <Input
                                value={item.label}
                                onChange={e => updateItem(i, 'label', e.target.value)}
                                placeholder="Item description"
                                className="flex-1"
                              />
                              <Button type="button" variant="ghost" size="icon" onClick={() => removeItem(i)}>
                                <Trash2 className="w-4 h-4 text-red-400" />
                              </Button>
                            </div>
                            <div className="ml-10">
                              <Select value={item.sop_id || ''} onValueChange={v => updateItem(i, 'sop_id', v || undefined)}>
                                <SelectTrigger className="text-xs"><SelectValue placeholder="Attach SOP (optional)" /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value={null}>No SOP</SelectItem>
                                  {sops.map(sop => (
                                    <SelectItem key={sop.id} value={sop.id}>{sop.title}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          </div>
                        )}
                      </Draggable>
                    ))}
                    {provided.placeholder}
                  </div>
                )}
              </Droppable>
            </DragDropContext>
            {form.items.length === 0 && (
              <p className="text-sm text-slate-400 text-center py-4">No items yet. Click "Add Item" to start.</p>
            )}
          </div>

          {id && isManager && !canDirectSave && (
            <div className="space-y-2 p-4 bg-amber-50 border border-amber-200 rounded-lg">
              <Label className="text-amber-800">Summary of Changes <span className="text-red-500">*</span></Label>
              <Textarea
                value={form.pending_change_summary || ''}
                onChange={e => setForm({ ...form, pending_change_summary: e.target.value })}
                placeholder="Briefly describe what you changed and why..."
                rows={2}
                className="bg-white"
              />
              <p className="text-xs text-amber-700">This will be reviewed by an admin before your changes go live.</p>
            </div>
          )}

          <div className="flex justify-end gap-3 pt-4">
            <Link to={createPageUrl('Checklists')}><Button variant="outline">Cancel</Button></Link>
            <Button onClick={handleSave} disabled={saveMutation.isPending} className="bg-indigo-600 hover:bg-indigo-700 gap-2">
              {saveMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {id && isManager && !canDirectSave ? 'Submit for Approval' : (id ? 'Update' : 'Create') + ' Checklist'}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}