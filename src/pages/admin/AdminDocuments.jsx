import { useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../context/AuthContext'

const CATEGORIES = [
  { value: 'insurance',     label: 'Insurance' },
  { value: 'registration',  label: 'Registration / IRP' },
  { value: 'permit',        label: 'Permit (NY, IFTA…)' },
  { value: 'hos',           label: 'HOS / ELD' },
  { value: 'dq',            label: 'Driver Qualification' },
  { value: 'general',       label: 'General' },
]

function fmt(bytes) {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function catLabel(v) {
  return CATEGORIES.find(c => c.value === v)?.label ?? v
}

export default function AdminDocuments() {
  const { driver } = useAuth()
  const [docs, setDocs]           = useState([])
  const [units, setUnits]         = useState([])
  const [driverList, setDriverList] = useState([])
  const [driverUnitMap, setDriverUnitMap] = useState({}) // unit_id -> [driver names]
  const [loading, setLoading]     = useState(true)
  const [showForm, setShowForm]   = useState(false)
  const [uploading, setUploading] = useState(false)
  const [companyFilter, setCompanyFilter] = useState('all')
  const [viewMode, setViewMode]   = useState('units') // 'units' | 'list'
  const [form, setForm] = useState({
    name: '', description: '', scope: 'all', unitId: '', category: 'general'
  })
  const [file, setFile]           = useState(null)
  const fileRef = useRef()
  // Reassign state
  const [editId, setEditId]         = useState(null)
  const [editScope, setEditScope]   = useState('all')
  const [editUnitId, setEditUnitId] = useState('')

  useEffect(() => { load() }, [])

  async function load() {
    const [{ data: docData }, { data: unitData }, { data: driverData }, { data: duData }] = await Promise.all([
      supabase.from('fleet_documents').select('*').order('created_at', { ascending: false }),
      supabase.from('units').select('*').eq('is_active', true).order('company_id').order('unit_number'),
      supabase.from('drivers').select('id, name, company_id').eq('is_active', true).eq('is_admin', false).order('name'),
      supabase.from('driver_units').select('unit_id, drivers(id, name)').eq('is_active', true),
    ])
    // Build unit_id -> driver names map
    const duMap = {}
    for (const du of duData ?? []) {
      if (!du.drivers) continue
      if (!duMap[du.unit_id]) duMap[du.unit_id] = []
      duMap[du.unit_id].push(du.drivers.name)
    }
    setDocs(docData ?? [])
    setUnits(unitData ?? [])
    setDriverList(driverData ?? [])
    setDriverUnitMap(duMap)
    setLoading(false)
  }

  // Docs that belong to a unit (by unit_id or by legacy vehicle_id matching clickup_task_id)
  function docsForUnit(unit) {
    return docs.filter(d =>
      (d.unit_id && d.unit_id === unit.id) ||
      (!d.unit_id && d.vehicle_id && d.vehicle_id === unit.clickup_task_id)
    )
  }

  // Docs with no unit assignment
  const unassignedDocs = docs.filter(d => {
    if (d.unit_id) return false
    const matchesUnit = units.some(u => u.clickup_task_id && u.clickup_task_id === d.vehicle_id)
    return !matchesUnit
  })

  const filteredUnits = companyFilter === 'all'
    ? units
    : units.filter(u => u.company_id === companyFilter)

  const filteredUnassigned = unassignedDocs.filter(d =>
    companyFilter === 'all' || d.fleet === companyFilter || d.fleet === 'all'
  )

  // Flat list for 'list' view
  const flatFiltered = docs.filter(d =>
    companyFilter === 'all' || d.fleet === companyFilter || d.fleet === 'all'
  )

  async function upload() {
    if (!file || !form.name.trim()) return
    setUploading(true)

    let fleet = 'all'
    let vehicle_id = null
    let vehicle_name = null
    let unit_id = null

    if (form.scope === 'fleet:carat') { fleet = 'carat' }
    else if (form.scope === 'fleet:pft') { fleet = 'pft' }
    else if (form.scope === 'unit' && form.unitId) {
      const unit = units.find(u => u.id === form.unitId)
      if (unit) {
        unit_id = unit.id
        fleet = unit.company_id
        vehicle_id = unit.clickup_task_id  // backward compat for driver view
        vehicle_name = `Truck ${unit.unit_number}`
      }
    }

    const folder = unit_id ?? vehicle_id ?? fleet
    const ext = file.name.split('.').pop()
    const safeName = `${folder}/${Date.now()}_${crypto.randomUUID()}.${ext}`

    const { data: uploadData, error: uploadErr } = await supabase.storage
      .from('fleet-documents')
      .upload(safeName, file, { contentType: file.type, upsert: false })

    if (uploadErr) { alert(`Upload failed: ${uploadErr.message}`); setUploading(false); return }

    await supabase.from('fleet_documents').insert({
      name: form.name.trim(),
      description: form.description.trim() || null,
      file_path: uploadData.path,
      file_type: file.type,
      file_size: file.size,
      category: form.category,
      fleet,
      vehicle_id,
      vehicle_name,
      unit_id,
      uploaded_by: driver?.id,
    })

    setForm({ name: '', description: '', scope: 'all', unitId: '', category: 'general' })
    setFile(null)
    if (fileRef.current) fileRef.current.value = ''
    setShowForm(false)
    setUploading(false)
    await load()
  }

  async function deleteDoc(doc) {
    if (!window.confirm(`Delete "${doc.name}"? This cannot be undone.`)) return
    await supabase.storage.from('fleet-documents').remove([doc.file_path])
    await supabase.from('fleet_documents').delete().eq('id', doc.id)
    await load()
  }

  async function openDoc(doc) {
    const { data } = await supabase.storage.from('fleet-documents').createSignedUrl(doc.file_path, 3600)
    if (data?.signedUrl) window.open(data.signedUrl, '_blank')
  }

  function startEdit(doc) {
    if (doc.unit_id) {
      setEditScope('unit')
      setEditUnitId(doc.unit_id)
    } else if (doc.fleet === 'carat') {
      setEditScope('fleet:carat')
      setEditUnitId('')
    } else if (doc.fleet === 'pft') {
      setEditScope('fleet:pft')
      setEditUnitId('')
    } else {
      setEditScope('all')
      setEditUnitId('')
    }
    setEditId(doc.id)
  }

  async function saveReassign(doc) {
    let fleet = 'all', vehicle_id = null, vehicle_name = null, unit_id = null
    if (editScope === 'fleet:carat') { fleet = 'carat' }
    else if (editScope === 'fleet:pft') { fleet = 'pft' }
    else if (editScope === 'unit' && editUnitId) {
      const unit = units.find(u => u.id === editUnitId)
      if (unit) {
        unit_id = unit.id
        fleet = unit.company_id
        vehicle_id = unit.clickup_task_id
        vehicle_name = `Truck ${unit.unit_number}`
      }
    }
    await supabase.from('fleet_documents').update({ fleet, vehicle_id, vehicle_name, unit_id }).eq('id', doc.id)
    setEditId(null)
    await load()
  }

  function AssignSelect({ scope, unitId, onScope, onUnitId, style = {} }) {
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', ...style }}>
        <select className="cf-input" style={{ flex: '1 1 160px' }} value={scope} onChange={e => { onScope(e.target.value); onUnitId('') }}>
          <optgroup label="Fleet-wide">
            <option value="all">All drivers</option>
            <option value="fleet:carat">◆ Carat Fleet only</option>
            <option value="fleet:pft">⬡ PFT Fleet only</option>
          </optgroup>
          <option value="unit">Specific Unit (Truck)</option>
        </select>
        {scope === 'unit' && (
          <select className="cf-input" style={{ flex: '1 1 140px' }} value={unitId} onChange={e => onUnitId(e.target.value)}>
            <option value="">— Select truck —</option>
            {units.filter(u => companyFilter === 'all' || u.company_id === companyFilter).map(u => (
              <option key={u.id} value={u.id}>
                🚛 {u.unit_number} ({u.company_id === 'carat' ? 'Carat' : 'PFT'})
              </option>
            ))}
          </select>
        )}
      </div>
    )
  }

  function DocRow({ doc }) {
    const icon = doc.file_type?.includes('pdf') ? '📄' : doc.file_type?.includes('image') ? '🖼️' : '📋'
    const audience = doc.vehicle_name ?? (doc.fleet === 'all' ? 'All drivers' : doc.fleet === 'carat' ? '◆ Carat' : '⬡ PFT')
    return (
      <div className="doc-row">
        <div className="doc-icon">{icon}</div>
        <div className="doc-info">
          <div className="doc-name">{doc.name}</div>
          {doc.description && <div className="doc-desc">{doc.description}</div>}
          <div className="doc-meta">
            <span className="doc-cat-chip">{catLabel(doc.category)}</span>
            {!doc.unit_id && <span className="doc-fleet-chip">{audience}</span>}
            {doc.file_size && <span style={{ color: 'var(--text-3)' }}>{fmt(doc.file_size)}</span>}
            <span style={{ color: 'var(--text-3)' }}>
              {new Date(doc.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
            </span>
          </div>
        </div>
        <div className="doc-actions">
          {editId === doc.id ? (
            <div className="doc-reassign-row">
              <AssignSelect
                scope={editScope} unitId={editUnitId}
                onScope={setEditScope} onUnitId={setEditUnitId}
                style={{ fontSize: 11 }}
              />
              <button className="btn-primary" style={{ fontSize: 11, padding: '4px 10px' }} onClick={() => saveReassign(doc)}>Save</button>
              <button className="btn-link" style={{ fontSize: 11 }} onClick={() => setEditId(null)}>Cancel</button>
            </div>
          ) : (
            <>
              <button className="btn-link" style={{ fontSize: 12 }} onClick={() => openDoc(doc)}>View ↗</button>
              <button className="btn-link" style={{ fontSize: 11 }} onClick={() => startEdit(doc)}>Reassign</button>
              <button className="maint-done-btn" style={{ fontSize: 11 }} onClick={() => deleteDoc(doc)}>Delete</button>
            </>
          )}
        </div>
      </div>
    )
  }

  function UnitCard({ unit }) {
    const [open, setOpen] = useState(false)
    const unitDocs = docsForUnit(unit)
    const assignedDrivers = driverUnitMap[unit.id] ?? []
    return (
      <div className="unit-card">
        <button className="unit-card-header" onClick={() => setOpen(o => !o)}>
          <div className="unit-card-left">
            <span className="unit-number">🚛 {unit.unit_number}</span>
            <span className={`unit-company-badge ${unit.company_id}`}>
              {unit.company_id === 'carat' ? '◆ Carat' : '⬡ PFT'}
            </span>
            {assignedDrivers.length > 0 && (
              <span className="unit-drivers-badge">
                👤 {assignedDrivers.join(' · ')}
              </span>
            )}
          </div>
          <div className="unit-card-right">
            <span className="unit-doc-count">{unitDocs.length} doc{unitDocs.length !== 1 ? 's' : ''}</span>
            <span className="doc-section-chevron">{open ? '▾' : '▸'}</span>
          </div>
        </button>
        {open && (
          <div className="unit-card-body">
            {unitDocs.length === 0 ? (
              <p className="unit-empty">No documents uploaded for this unit.</p>
            ) : (
              <div className="doc-list">
                {unitDocs.map(doc => <DocRow key={doc.id} doc={doc} />)}
              </div>
            )}
            <button
              className="btn-link unit-add-doc"
              onClick={() => {
                setForm(f => ({ ...f, scope: 'unit', unitId: unit.id }))
                setShowForm(true)
                setTimeout(() => document.querySelector('.assign-form')?.scrollIntoView({ behavior: 'smooth' }), 50)
              }}
            >
              + Add document to this unit
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="admin-docs">
      {/* Toolbar */}
      <div className="admin-drivers-toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="admin-filter-row">
          {['all', 'carat', 'pft'].map(f => (
            <button key={f} className={`filter-btn ${companyFilter === f ? 'active' : ''}`}
              onClick={() => setCompanyFilter(f)}>
              {f === 'all' ? 'All Fleets' : f === 'carat' ? '◆ Carat' : '⬡ PFT'}
            </button>
          ))}
        </div>
        <div className="admin-filter-row" style={{ marginLeft: 8 }}>
          <button className={`filter-btn ${viewMode === 'units' ? 'active' : ''}`} onClick={() => setViewMode('units')}>By Unit</button>
          <button className={`filter-btn ${viewMode === 'list' ? 'active' : ''}`} onClick={() => setViewMode('list')}>All Docs</button>
        </div>
        <button className="btn-primary" onClick={() => setShowForm(v => !v)} style={{ marginLeft: 'auto' }}>
          + Upload Document
        </button>
      </div>

      {/* Upload form */}
      {showForm && (
        <div className="assign-form" style={{ marginBottom: 16 }}>
          <div className="cf-row">
            <label className="cf-label">Document Name *</label>
            <input className="cf-input" placeholder="e.g. Truck 130 Registration 2025"
              value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
          </div>
          <div className="cf-row">
            <label className="cf-label">Description (optional)</label>
            <input className="cf-input" placeholder="e.g. Expires Oct 2025"
              value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} />
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <div className="cf-row" style={{ flex: 2, minWidth: 200 }}>
              <label className="cf-label">Assign to *</label>
              <AssignSelect
                scope={form.scope} unitId={form.unitId}
                onScope={s => setForm(f => ({ ...f, scope: s }))}
                onUnitId={id => setForm(f => ({ ...f, unitId: id }))}
              />
            </div>
            <div className="cf-row" style={{ flex: 1, minWidth: 140 }}>
              <label className="cf-label">Category</label>
              <select className="cf-input" value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
                {CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>
          </div>
          <div className="cf-row">
            <label className="cf-label">File * (PDF, image, or document)</label>
            <input ref={fileRef} type="file" className="cf-input"
              accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.xls,.xlsx"
              onChange={e => setFile(e.target.files?.[0] ?? null)} />
          </div>
          <div className="cf-actions">
            <span className="cf-topics-count">{file ? `${file.name} · ${fmt(file.size)}` : 'No file selected'}</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn-link" onClick={() => { setShowForm(false); setFile(null) }}>Cancel</button>
              <button className="btn-primary" onClick={upload}
                disabled={!file || !form.name.trim() || (form.scope === 'unit' && !form.unitId) || uploading}>
                {uploading ? 'Uploading…' : 'Upload'}
              </button>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="page-loader">Loading documents…</div>
      ) : viewMode === 'units' ? (
        /* ── Units view ── */
        <div>
          {filteredUnits.length === 0 ? (
            <p className="empty-state">No units found. Run the database migration to add units.</p>
          ) : (
            <div className="units-list">
              {filteredUnits.map(unit => <UnitCard key={unit.id} unit={unit} />)}
            </div>
          )}

          {/* Fleet-wide / unassigned docs */}
          {filteredUnassigned.length > 0 && (
            <div style={{ marginTop: 24 }}>
              <div className="unit-section-label">Fleet-wide &amp; Unassigned Documents</div>
              <div className="doc-list">
                {filteredUnassigned.map(doc => <DocRow key={doc.id} doc={doc} />)}
              </div>
            </div>
          )}

          {filteredUnits.length > 0 && filteredUnassigned.length === 0 && docs.length === 0 && (
            <p className="empty-state" style={{ marginTop: 16 }}>No documents uploaded yet. Use "+ Upload Document" to add the first one.</p>
          )}
        </div>
      ) : (
        /* ── Flat list view ── */
        <div>
          {flatFiltered.length === 0 ? (
            <p className="empty-state">No documents found.</p>
          ) : (
            <div className="doc-list">
              {flatFiltered.map(doc => <DocRow key={doc.id} doc={doc} />)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
