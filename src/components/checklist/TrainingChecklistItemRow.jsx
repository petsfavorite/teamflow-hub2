import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import { base44 } from '@/api/base44Client';
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Upload, X, Loader2, BookOpen, Eye, ShieldCheck } from 'lucide-react';
import { toast } from "sonner";
import { formatDateTime } from '@/lib/timezone';

// Training checklist item: three checks per item.
//   Read   — derived from the trainee's SOP read state (passed in as `read`); not toggled here.
//   Shown  — any assignee can toggle it once the trainee has been shown.
//   Proven — only trainers / managers / admins can toggle it.
// Items without a linked SOP skip the Read check.
export default function TrainingChecklistItemRow({
  item, index, notes, onNotesChange, onItemUpdate, canMarkProven, read, traineeName,
}) {
  const [uploading, setUploading] = useState(false);
  const [photoUrl, setPhotoUrl] = useState(item.photo_url || '');

  const handlePhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const { file_url } = await base44.integrations.Core.UploadFile({ file });
      setPhotoUrl(file_url);
      onItemUpdate(index, { photo_url: file_url });
      toast.success('Photo uploaded');
    } catch {
      toast.error('Failed to upload photo');
    } finally {
      setUploading(false);
    }
  };

  const removePhoto = () => {
    setPhotoUrl('');
    onItemUpdate(index, { photo_url: '' });
  };

  const hasSop = !!item.sop_id;
  const shown = item.shown || {};
  const proven = item.proven || {};
  const allDone = (hasSop ? read : true) && !!shown.checked && !!proven.checked;

  return (
    <div className={`p-4 rounded-xl border transition-all ${allDone ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-slate-200'}`}>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-start gap-2 mb-1">
            {hasSop ? (
              <Link to={createPageUrl('SOPDetail') + `?id=${item.sop_id}`} className="text-sm font-medium text-indigo-600 hover:text-indigo-700 underline">
                {item.label}
              </Link>
            ) : (
              <span className="text-sm font-medium text-slate-800">{item.label}</span>
            )}
          </div>
          {traineeName && <p className="text-xs text-slate-500 mb-2">Trainee: {traineeName}</p>}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-2">
            {/* Read — derived */}
            <div className={`flex items-start gap-2 p-2 rounded-lg border ${hasSop ? 'border-slate-200' : 'border-slate-100 opacity-50'}`}>
              <Checkbox checked={hasSop ? !!read : false} disabled className="mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-700 flex items-center gap-1"><BookOpen className="w-3 h-3" /> Read</p>
                <p className="text-[11px] text-slate-500">
                  {hasSop ? (read ? `Read by ${traineeName || 'trainee'}` : 'Trainee opens & marks the SOP read') : 'No SOP — skipped'}
                </p>
              </div>
            </div>

            {/* Shown — any assignee */}
            <div className={`flex items-start gap-2 p-2 rounded-lg border ${shown.checked ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200'}`}>
              <Checkbox checked={!!shown.checked} onCheckedChange={() => onItemUpdate(index, { shown: !shown.checked })} className="mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-700 flex items-center gap-1"><Eye className="w-3 h-3" /> Shown</p>
                <p className="text-[11px] text-slate-500">
                  {shown.checked ? `${shown.checked_by_name || ''} · ${formatDateTime(shown.checked_at)}` : 'Trainee has been shown how to do it'}
                </p>
              </div>
            </div>

            {/* Proven — trainers / managers / admins */}
            <div className={`flex items-start gap-2 p-2 rounded-lg border ${proven.checked ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200'}`}>
              <Checkbox
                checked={!!proven.checked}
                onCheckedChange={() => canMarkProven && onItemUpdate(index, { proven: !proven.checked })}
                disabled={!canMarkProven}
                className="mt-0.5"
              />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-700 flex items-center gap-1"><ShieldCheck className="w-3 h-3" /> Proven</p>
                <p className="text-[11px] text-slate-500">
                  {proven.checked
                    ? `${proven.checked_by_name || ''} · ${formatDateTime(proven.checked_at)}`
                    : (canMarkProven ? 'Trainer has seen the trainee do it' : 'Trainers only')}
                </p>
              </div>
            </div>
          </div>

          <div className="mt-3 space-y-2">
            <Textarea
              placeholder="Add notes (optional)"
              value={notes[index] || ''}
              onChange={e => onNotesChange(index, e.target.value)}
              className="text-xs h-16 resize-none"
            />
            <div className="space-y-2">
              {photoUrl && (
                <div className="relative inline-block">
                  <img src={photoUrl} alt="Item photo" className="h-24 w-24 object-cover rounded-lg border border-slate-200" />
                  <button onClick={removePhoto} className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1 hover:bg-red-600 transition-colors">
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
              <div>
                <input type="file" id={`photo-tr-${index}`} accept="image/*" onChange={handlePhotoUpload} className="hidden" />
                <label htmlFor={`photo-tr-${index}`}>
                  <Button asChild variant="outline" size="sm" className="gap-2 cursor-pointer" disabled={uploading}>
                    <span>
                      {uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                      {photoUrl ? 'Change photo' : 'Add photo'}
                    </span>
                  </Button>
                </label>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}