import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Download, FileUp, Layers, Lock, LogOut, Pencil, Plus, ShieldCheck, Trash2, Upload } from 'lucide-react';
import Button from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import LoginModal from '@/components/ui/LoginModal';
import Modal from '@/components/ui/Modal';
import SupplierPicker from '@/components/SupplierPicker';
import {
  formatCurrency,
  formatDate,
  formatInventoryQty,
  getQuantityBreakdown,
  isExpired,
  isExpiringWithin,
  normalizeExpiry,
  parseExpiry,
} from '@/utils/formatters';
import { filterMedicines } from '@/utils/medicineSearch';
import { compareWithBill, purchaseLine, purchaseTotals, unitCost } from '@/utils/purchaseTotals';
import { buildSupplierOptions, findSupplierOption } from '@/utils/supplierOptions';

const ROWS_PER_PAGE = 100;

const initialForm = {
  name: '',
  pack: '',
  hsn_code: '',
  batch: '',
  expiry: '',
  mrp: '',
  purchase_cost_input: '',
  stock_qty: '',
  tablets_per_sheet: 0,
  supplier_name: '',
  item_category: 'Medicine',
  rack_number: '',
  product_type: 'Ethical',
  combination: '',
};

const initialBulkRow = {
  name: '',
  rack_number: '',
  batch: '',
  expiry: '',
  mrp: '',
  purchase_cost_input: '',
  stock_qty: '',
  tablets_per_sheet: '',
  product_type: 'Ethical',
  combination: '',
};

function createBulkRows(count = 5) {
  return Array.from({ length: count }, () => ({ ...initialBulkRow }));
}

function parseCombinations(value) {
  return String(value || '')
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean);
}

function getCategoryBadge(category) {
  if (category === 'Medicine') return <span className="inline-flex items-center justify-center w-5 h-5 rounded text-xs font-bold bg-yellow-100 text-yellow-700 mr-2" title="Medicine">M</span>;
  if (category === 'General') return <span className="inline-flex items-center justify-center w-5 h-5 rounded text-xs font-bold bg-blue-100 text-blue-700 mr-2" title="General">G</span>;
  if (category === 'Surgical') return <span className="inline-flex items-center justify-center w-5 h-5 rounded text-xs font-bold bg-green-100 text-green-700 mr-2" title="Surgical">S</span>;
  return null;
}

function getProductTypeShortLabel(type) {
  return String(type || '').toLowerCase() === 'ethical' ? 'E' : 'G';
}

function getLowStockThreshold(stockQty) {
  const qty = Number(stockQty) || 0;
  if (qty <= 0) return 0;
  return Math.max(1, Math.ceil(qty * 0.2));
}

function getPurchaseCostInputValue(item) {
  const basePurchaseRate = Number(item.purchase_rate) || 0;
  const tabletsPerSheet = Number(item.tablets_per_sheet) || 0;
  const isMedicineWithSheets = item.item_category === 'Medicine' && tabletsPerSheet > 0;

  if (isMedicineWithSheets) {
    return String(Number((basePurchaseRate * tabletsPerSheet).toFixed(2)));
  }

  return basePurchaseRate > 0 ? String(basePurchaseRate) : '';
}

function getStoredPurchaseRate(form, itemCategory) {
  const purchaseCostInput = Number(form.purchase_cost_input || 0);
  const tabletsPerSheet = Number(form.tablets_per_sheet || 0);

  if (itemCategory === 'Medicine' && tabletsPerSheet > 0) {
    return Number((purchaseCostInput / tabletsPerSheet).toFixed(4));
  }

  return purchaseCostInput;
}

function buildMedicinePayload(form, itemCategory) {
  return {
    name: String(form.name || '').trim().toUpperCase(),
    pack: String(form.pack || '').trim(),
    hsn_code: '', // kept for db constraint
    batch: String(form.batch || '').trim(),
    expiry: normalizeExpiry(form.expiry),
    mrp: Number(form.mrp || 0),
    rate: Number(form.mrp || 0), // Default rate to MRP since Rate is removed from UI
    purchase_rate: getStoredPurchaseRate(form, itemCategory),
    stock_qty: Number(form.stock_qty || 0),
    reorder_level: getLowStockThreshold(form.stock_qty),
    sgst_percent: 0,
    cgst_percent: 0,
    tablets_per_sheet: itemCategory === 'Medicine' ? Number(form.tablets_per_sheet || 0) : 0,
    supplier_name: form.supplier_name || '',
    item_category: itemCategory,
    rack_number: String(form.rack_number || '').trim(),
    product_type: itemCategory === 'Medicine'
      ? String(form.product_type || 'Ethical').trim() || 'Ethical'
      : '',
    combination: parseCombinations(form.combination).join(', '),
  };
}

function getPurchaseCostLines(item) {
  const unitCost = Number(item.purchase_rate) || 0;
  const tabletsPerSheet = Number(item.tablets_per_sheet) || 0;
  const isMedicine = item.item_category === 'Medicine';
  const isMedicineWithSheets = isMedicine && tabletsPerSheet > 0;

  if (isMedicineWithSheets) {
    return [
      `Per medicine: ${formatCurrency(unitCost)}`,
      `Per sheet: ${formatCurrency(unitCost * tabletsPerSheet)}`,
    ];
  }

  if (isMedicine) {
    return [`Per medicine: ${formatCurrency(unitCost)}`];
  }

  return [`Per quantity: ${formatCurrency(unitCost)}`];
}

const BULK_CELL = 'px-1.5 py-1';
const BULK_INPUT =
  'w-full rounded border border-slate-300 px-1.5 py-1 text-xs outline-none focus:border-primary focus:ring-1 focus:ring-primary/20';

function getBulkColumnKeys(itemCategory) {
  const columns = ['name', 'rack_number', 'batch', 'expiry', 'mrp', 'purchase_cost_input', 'stock_qty'];
  if (itemCategory === 'Medicine') columns.push('tablets_per_sheet', 'product_type');
  columns.push('combination');
  return columns;
}

function focusBulkCell(rowIndex, colKey) {
  const el = document.getElementById(`bulk-cell-${rowIndex}-${colKey}`);
  if (!el) return;
  el.focus();
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (typeof el.select === 'function' && el.tagName === 'INPUT' && el.type !== 'number') {
    el.select();
  }
}

function shouldNavigateHorizontal(e) {
  const { key, target } = e;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return true;
  if (target.tagName === 'SELECT') return true;
  if (target.tagName !== 'INPUT' || target.type === 'number') return true;
  const len = target.value?.length ?? 0;
  const start = target.selectionStart ?? 0;
  const end = target.selectionEnd ?? 0;
  if (key === 'ArrowLeft') return start === 0 && end === 0;
  return start === len && end === len;
}

function handleBulkCellKeyDown(e, { rowIndex, colKey, columnKeys, rowCount, onBeforeNavigate }) {
  const navKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'];
  if (!navKeys.includes(e.key)) return;
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !shouldNavigateHorizontal(e)) return;

  const colIdx = columnKeys.indexOf(colKey);
  if (colIdx === -1) return;

  e.preventDefault();
  onBeforeNavigate?.();

  let nextRow = rowIndex;
  let nextColIdx = colIdx;

  switch (e.key) {
    case 'ArrowUp':
      nextRow = Math.max(0, rowIndex - 1);
      break;
    case 'ArrowDown':
    case 'Enter':
      nextRow = Math.min(rowCount - 1, rowIndex + 1);
      break;
    case 'ArrowLeft':
      nextColIdx = Math.max(0, colIdx - 1);
      break;
    case 'ArrowRight':
      nextColIdx = Math.min(columnKeys.length - 1, colIdx + 1);
      break;
    default:
      break;
  }

  focusBulkCell(nextRow, columnKeys[nextColIdx]);
}

function BulkProductNameInput({
  value,
  rowIndex,
  activeRowIndex,
  onFocusRow,
  onChange,
  onSelectProduct,
  columnKeys,
  rowCount,
  catalog = [],
}) {
  const inputRef = useRef(null);
  const [results, setResults] = useState([]);
  const [dropdownStyle, setDropdownStyle] = useState(null);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const isActive = activeRowIndex === rowIndex;

  useEffect(() => {
    setHighlightIndex(0);
  }, [results]);

  useEffect(() => {
    const q = String(value || '').trim();
    if (!isActive || !q) {
      setResults([]);
      return undefined;
    }

    const timer = setTimeout(() => {
      setResults(filterMedicines(catalog, q, 40));
    }, 60);

    return () => clearTimeout(timer);
  }, [value, isActive, catalog]);

  useEffect(() => {
    if (!isActive || !results.length || !inputRef.current) {
      setDropdownStyle(null);
      return undefined;
    }

    function updatePosition() {
      const rect = inputRef.current?.getBoundingClientRect();
      if (!rect) return;
      setDropdownStyle({
        position: 'fixed',
        top: rect.bottom + 4,
        left: rect.left,
        width: Math.max(rect.width, 320),
        zIndex: 9999,
      });
    }

    updatePosition();
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isActive, results]);

  function handleSelect(item, moveToNextField = false) {
    onSelectProduct(item);
    setResults([]);
    onFocusRow(null);
    if (moveToNextField) {
      setTimeout(() => focusBulkCell(rowIndex, 'rack_number'), 0);
    }
  }

  function handleKeyDown(e) {
    if (isActive && results.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIndex((i) => Math.min(results.length - 1, i + 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIndex((i) => Math.max(0, i - 1));
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSelect(results[highlightIndex], true);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setResults([]);
        onFocusRow(null);
        return;
      }
    }

    handleBulkCellKeyDown(e, {
      rowIndex,
      colKey: 'name',
      columnKeys,
      rowCount,
      onBeforeNavigate: () => {
        setResults([]);
        onFocusRow(null);
      },
    });
  }

  return (
    <>
      <input
        ref={inputRef}
        id={`bulk-cell-${rowIndex}-name`}
        className={BULK_INPUT}
        value={value}
        placeholder="Product name..."
        onFocus={() => onFocusRow(rowIndex)}
        onChange={(e) => {
          onFocusRow(rowIndex);
          onChange(e.target.value);
        }}
        onBlur={() => {
          setTimeout(() => onFocusRow(null), 180);
        }}
        onKeyDown={handleKeyDown}
      />
      {isActive && dropdownStyle && results.length > 0 && createPortal(
        <div
          style={dropdownStyle}
          className="max-h-56 overflow-auto rounded-lg border border-slate-200 bg-white shadow-xl"
          onMouseDown={(e) => e.preventDefault()}
        >
          {results.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              className={`flex w-full items-start gap-2 border-b border-slate-50 px-2 py-1.5 text-left text-xs transition last:border-b-0 ${
                idx === highlightIndex ? 'bg-blue-50' : 'hover:bg-blue-50'
              }`}
              onClick={() => handleSelect(item, true)}
            >
              <span className="mt-0.5">{getCategoryBadge(item.item_category || 'Medicine')}</span>
              <span className="min-w-0 flex-1">
                <span className="font-semibold text-slate-900">{item.name}</span>
                {item.rack_number ? (
                  <span className="ml-2 text-xs text-slate-500">Rack {item.rack_number}</span>
                ) : null}
                {String(item.combination || '').trim() ? (
                  <span className="mt-0.5 block truncate text-xs text-slate-500">{item.combination}</span>
                ) : null}
              </span>
              <span className="shrink-0 text-xs font-semibold text-blue-600">{formatCurrency(item.mrp)}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

export default function Inventory({ toast, initialFilter = 'all' }) {
  const [medicines, setMedicines] = useState([]);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filter, setFilter] = useState(initialFilter);
  const [sortKey, setSortKey] = useState('name');
  const [sortDir, setSortDir] = useState('asc');
  const [modalOpen, setModalOpen] = useState(false);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [form, setForm] = useState(initialForm);
  const [bulkRows, setBulkRows] = useState(() => createBulkRows());
  const [bulkSupplierName, setBulkSupplierName] = useState('');
  const [bulkItemCategory, setBulkItemCategory] = useState('Medicine');
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkActiveProductRow, setBulkActiveProductRow] = useState(null);
  const [supplierImportOpen, setSupplierImportOpen] = useState(false);
  const [supplierImportMeta, setSupplierImportMeta] = useState({ file_name: '', format: '', supplier_name: '', review_count: 0, strategy: '' });
  const [supplierImportRows, setSupplierImportRows] = useState([]);
  const [supplierImportSaving, setSupplierImportSaving] = useState(false);
  const [supplierImportReviewOnly, setSupplierImportReviewOnly] = useState(false);
  const [supplierBillTotal, setSupplierBillTotal] = useState('');
  const [supplierCostWithGst, setSupplierCostWithGst] = useState(true);
  const bulkColumnKeys = useMemo(() => getBulkColumnKeys(bulkItemCategory), [bulkItemCategory]);
  const handleBulkNavigate = useCallback(
    (e, rowIndex, colKey) => {
      handleBulkCellKeyDown(e, {
        rowIndex,
        colKey,
        columnKeys: bulkColumnKeys,
        rowCount: bulkRows.length,
      });
    },
    [bulkColumnKeys, bulkRows.length],
  );
  const [editingId, setEditingId] = useState(null);
  const [itemCategory, setItemCategory] = useState('Medicine');
  const [suppliers, setSuppliers] = useState([]);
  const fileRef = useRef(null);
  const formRef = useRef(null);

  // --- Authentication state ---
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    return sessionStorage.getItem('inventory_auth') === 'true';
  });
  const [loginOpen, setLoginOpen] = useState(false);
  const pendingAction = useRef(null);

  /** Wraps an action so it only runs after login */
  const requireAuth = useCallback(
    (action) => {
      if (isAuthenticated) {
        action();
      } else {
        pendingAction.current = action;
        setLoginOpen(true);
      }
    },
    [isAuthenticated],
  );

  function handleAuthenticated() {
    setIsAuthenticated(true);
    sessionStorage.setItem('inventory_auth', 'true');
    setLoginOpen(false);
    // Run the action that was blocked
    if (pendingAction.current) {
      pendingAction.current();
      pendingAction.current = null;
    }
  }

  function handleLogout() {
    setIsAuthenticated(false);
    sessionStorage.removeItem('inventory_auth');
    toast?.('Inventory locked', 'success');
  }

  // Saved suppliers plus every distributor name already used on stock.
  const supplierOptions = useMemo(
    () => buildSupplierOptions(suppliers, medicines.map((item) => item.supplier_name)),
    [suppliers, medicines],
  );

  function handleSupplierAdded(saved) {
    if (!saved?.name) return;
    setSuppliers((prev) => (findSupplierOption(buildSupplierOptions(prev), saved.name) ? prev : [...prev, saved]));
  }

  /** Makes sure the chosen distributor is in the saved supplier list (Settings). */
  async function ensureSupplierSaved(name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) return '';
    const known = findSupplierOption(buildSupplierOptions(suppliers), trimmed);
    if (known) return known.name;
    const saved = await window.api.suppliers.add({ name: trimmed, details: '' });
    handleSupplierAdded(saved);
    return saved?.name || trimmed;
  }

  async function load() {
    const [nextMedicines, nextSuppliers] = await Promise.all([
      window.api.medicines.getAll(),
      window.api.suppliers.getAll(),
    ]);
    startTransition(() => {
      setMedicines(Array.isArray(nextMedicines) ? nextMedicines : []);
      setSuppliers(Array.isArray(nextSuppliers) ? nextSuppliers : []);
    });
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  useEffect(() => {
    // Clearing the box applies at once; typing waits briefly between keystrokes.
    if (!search.trim()) {
      setDebouncedSearch('');
      return undefined;
    }
    const timer = setTimeout(() => setDebouncedSearch(search), 120);
    return () => clearTimeout(timer);
  }, [search]);

  const batchCountByName = useMemo(() => {
    const counts = new Map();
    medicines.forEach((item) => {
      const key = String(item.name || '').trim().toUpperCase();
      if (!key) return;
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return counts;
  }, [medicines]);

  const searchTokens = useMemo(
    () => debouncedSearch.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [debouncedSearch],
  );

  const filtered = useMemo(() => {
    const expiryCache = new Map();
    const createdCache = new Map();
    const getExpiry = (item) => {
      if (!expiryCache.has(item.id)) {
        expiryCache.set(item.id, parseExpiry(item.expiry)?.getTime() || 0);
      }
      return expiryCache.get(item.id);
    };
    const getCreated = (item) => {
      if (!createdCache.has(item.id)) {
        createdCache.set(
          item.id,
          Date.parse(String(item.created_at || '').replace(' ', 'T') + 'Z') || 0,
        );
      }
      return createdCache.get(item.id);
    };

    const result = medicines.filter((item) => {
      if (searchTokens.length > 0) {
        const haystack = [
          item.name,
          item.hsn_code,
          item.batch,
          item.supplier_name,
          item.combination,
        ]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!searchTokens.every((token) => haystack.includes(token))) return false;
      }
      if (filter === 'low-stock') return Number(item.stock_qty) <= Number(item.reorder_level);
      if (filter === 'expiring-soon') return isExpiringWithin(item.expiry, 90);
      if (filter === 'expired') return isExpired(item.expiry);
      return true;
    });

    result.sort((a, b) => {
      if (sortKey === 'expiry') {
        const timeA = getExpiry(a);
        const timeB = getExpiry(b);
        if (timeA !== timeB) return sortDir === 'asc' ? timeA - timeB : timeB - timeA;
        return String(a.name || '').localeCompare(String(b.name || ''));
      }
      if (sortKey === 'created_at') {
        const timeA = getCreated(a);
        const timeB = getCreated(b);
        if (timeA !== timeB) return sortDir === 'asc' ? timeA - timeB : timeB - timeA;
        return String(a.name || '').localeCompare(String(b.name || ''));
      }
      const first = a[sortKey] ?? '';
      const second = b[sortKey] ?? '';
      const comparison =
        typeof first === 'number' || typeof second === 'number'
          ? Number(first) - Number(second)
          : String(first).localeCompare(String(second));
      if (comparison !== 0) return sortDir === 'asc' ? comparison : -comparison;
      const nameCmp = String(a.name || '').localeCompare(String(b.name || ''));
      if (nameCmp !== 0) return nameCmp;
      return getExpiry(a) - getExpiry(b);
    });
    return result;
  }, [filter, medicines, searchTokens, sortDir, sortKey]);

  // Drawing every product at once (≈80k DOM nodes for ~1,850 items) made the
  // page slow to open and to clear search, so rows are shown in pages.
  // The count resets whenever the search, filter or sort changes.
  const listKey = `${debouncedSearch}|${filter}|${sortKey}|${sortDir}`;
  const [rowPaging, setRowPaging] = useState({ key: listKey, count: ROWS_PER_PAGE });
  if (rowPaging.key !== listKey) {
    // React's "adjust state during render" pattern: forget the old count as soon as
    // the list changes, so returning to an earlier search starts at 100 again.
    setRowPaging({ key: listKey, count: ROWS_PER_PAGE });
  }
  const visibleCount = rowPaging.key === listKey ? rowPaging.count : ROWS_PER_PAGE;
  const visibleRows = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);
  const showMoreRows = (count) => setRowPaging({ key: listKey, count });

  function matchedViaCombinationOnly(item) {
    if (searchTokens.length === 0) return false;
    const name = String(item.name || '').toLowerCase();
    const combination = String(item.combination || '').toLowerCase();
    return searchTokens.some((token) => combination.includes(token) && !name.includes(token));
  }

  function openAddModal() {
    requireAuth(() => {
      setEditingId(null);
      setForm(initialForm);
      setItemCategory('Medicine');
      setModalOpen(true);
    });
  }

  function openBulkModal() {
    requireAuth(() => {
      setBulkRows(createBulkRows());
      setBulkSupplierName('');
      setBulkItemCategory('Medicine');
      setBulkActiveProductRow(null);
      setBulkModalOpen(true);
    });
  }

  function openEditModal(item) {
    requireAuth(() => {
      setEditingId(item.id);
      setForm({
        ...item,
        pack: item.pack || '',
        purchase_cost_input: getPurchaseCostInputValue(item),
      });
      setItemCategory(item.item_category || 'Medicine');
      setModalOpen(true);
    });
  }

  function updateBulkRow(index, changes) {
    setBulkRows((rows) => rows.map((row, rowIndex) => (
      rowIndex === index ? { ...row, ...changes } : row
    )));
  }

  function applyBulkProductSuggestion(index, item) {
    updateBulkRow(index, {
      name: item.name || '',
      rack_number: item.rack_number || '',
      tablets_per_sheet: item.tablets_per_sheet ? String(item.tablets_per_sheet) : '',
      combination: item.combination || '',
      product_type: item.product_type || 'Ethical',
    });
  }

  function removeBulkRow(index) {
    setBulkRows((rows) => rows.length === 1 ? createBulkRows(1) : rows.filter((_, rowIndex) => rowIndex !== index));
  }

  function addBulkRows(count = 1) {
    setBulkRows((rows) => [...rows, ...createBulkRows(count)]);
  }

  function getFilledBulkRows() {
    return bulkRows
      .map((row, index) => ({ row, index }))
      // Product type always has a default ("Ethical"), so it alone doesn't make a row filled.
      .filter(({ row }) => Object.entries(row).some(
        ([key, value]) => key !== 'product_type' && String(value ?? '').trim() !== '',
      ));
  }

  async function submitBulk() {
    const filledRows = getFilledBulkRows();

    if (!filledRows.length) {
      toast('Add at least one product row', 'error');
      return;
    }

    const invalidRow = filledRows.find(({ row }) => (
      !String(row.name || '').trim()
      || Number(row.mrp || 0) <= 0
      || Number(row.purchase_cost_input || 0) <= 0
      || Number(row.stock_qty || 0) <= 0
    ));

    if (invalidRow) {
      toast(`Row ${invalidRow.index + 1}: product name, MRP, purchase cost, and stock quantity are required`, 'error');
      return;
    }

    setBulkSaving(true);
    try {
      const bulkSupplier = await ensureSupplierSaved(bulkSupplierName);
      const payloads = filledRows.map(({ row }) => buildMedicinePayload(
        {
          ...initialForm,
          ...row,
          supplier_name: bulkSupplier,
          item_category: bulkItemCategory,
          tablets_per_sheet: bulkItemCategory === 'Medicine' ? row.tablets_per_sheet : 0,
        },
        bulkItemCategory,
      ));

      await window.api.medicines.addMany(payloads);
      toast(`${payloads.length} products added successfully`);
      setBulkModalOpen(false);
      setBulkRows(createBulkRows());
      setBulkSupplierName('');
      setBulkItemCategory('Medicine');
      await load();
    } catch (error) {
      toast(error?.message || 'Unable to save bulk stock', 'error');
      console.error('Bulk stock save failed:', error);
    } finally {
      setBulkSaving(false);
    }
  }

  function openAddBatchModal(item) {
    requireAuth(() => {
      setEditingId(null);
      setForm({
        ...initialForm,
        name: item.name || '',
        pack: item.pack || '',
        mrp: item.mrp ?? '',
        tablets_per_sheet: Number(item.tablets_per_sheet) || 0,
        supplier_name: item.supplier_name || '',
        item_category: item.item_category || 'Medicine',
        rack_number: item.rack_number || '',
        product_type: item.product_type || 'Ethical',
        combination: item.combination || '',
        batch: '',
        expiry: '',
        stock_qty: '',
        purchase_cost_input: '',
      });
      setItemCategory(item.item_category || 'Medicine');
      setModalOpen(true);
    });
  }

  async function submit(event) {
    event?.preventDefault?.();

    if (formRef.current && !formRef.current.reportValidity()) {
      return;
    }

    try {
      const supplierName = await ensureSupplierSaved(form.supplier_name);
      const payload = buildMedicinePayload({ ...form, supplier_name: supplierName }, itemCategory);

      const itemType = itemCategory;

      if (editingId) {
        await window.api.medicines.update(editingId, payload);
        toast(`${itemType} updated successfully`);
      } else {
        await window.api.medicines.add(payload);
        toast(`${itemType} added successfully`);
      }

      setModalOpen(false);
      setForm(initialForm);
      setItemCategory('Medicine');
      await load();
    } catch (error) {
      toast(error?.message || 'Unable to save', 'error');
      console.error('Medicine save failed:', error);
    }
  }

  function remove(id) {
    requireAuth(async () => {
      if (!window.confirm('Delete this medicine?')) return;
      await window.api.medicines.delete(id);
      toast('Medicine deleted');
      load();
    });
  }

  async function importDatabase() {
    requireAuth(async () => {
      if (!window.confirm('WARNING: This will replace your ENTIRE database (medicines, bills, settings) with the backup file. The app will restart automatically. Continue?')) return;
      
      const result = await window.api.medicines.importDatabase();
      if (result.success) {
        toast('Database restored successfully. Application is restarting...');
      } else if (result.error) {
        toast(`Restore failed: ${result.error}`, 'error');
      }
    });
  }

  function handleExportDatabase() {
    requireAuth(async () => {
      const result = await window.api.medicines.exportDatabase();
      if (result.success) {
        toast('Database backup exported successfully');
      } else if (result.error) {
        toast(`Export failed: ${result.error}`, 'error');
      }
    });
  }

  function openSupplierImport() {
    requireAuth(async () => {
      const result = await window.api.supplierImport.pickAndParse();
      if (!result || result.canceled) return;
      if (!result.success) {
        toast(result.message || 'Could not read supplier file', 'error');
        return;
      }

      const latestSuppliers = await window.api.suppliers.getAll();
      setSuppliers(latestSuppliers);

      // Prefer supplier detected from the attachment; fall back to matching existing name.
      const detected = String(result.supplier_name || '').trim();
      const matched = findSupplierOption(
        buildSupplierOptions(latestSuppliers, medicines.map((item) => item.supplier_name)),
        detected,
      );
      const supplier_name = matched?.name || detected;

      setSupplierImportMeta({
        file_name: result.file_name || '',
        format: result.format || '',
        supplier_name,
        review_count: result.review_count || 0,
        strategy: result.strategy || '',
      });
      setSupplierImportReviewOnly(false);
      setSupplierBillTotal(result.invoice?.totals?.invoice_total || '');
      setSupplierCostWithGst(true);
      setSupplierImportRows((result.items || []).map((row) => ({
        ...row,
        bill_rate: row.bill_rate ?? row.purchase_rate ?? row.rate ?? '',
        supplier_name: supplier_name || row.supplier_name || '',
      })));
      setSupplierImportOpen(true);
    });
  }

  const supplierImportTotals = purchaseTotals(supplierImportRows.filter((row) => row.selected !== false));
  const supplierBillCheck = compareWithBill(supplierImportTotals.exact, supplierBillTotal);
  const supplierImportReviewCount = supplierImportRows.filter((row) => row?.needs_review).length;

  function updateSupplierImportRow(index, patch) {
    setSupplierImportRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function confirmSupplierImport() {
    const selected = supplierImportRows.filter((row) => row.selected !== false && String(row.name || '').trim());
    if (!selected.length) {
      toast('Select at least one medicine to import', 'error');
      return;
    }
    if (!String(supplierImportMeta.supplier_name || '').trim()) {
      toast('Enter or select a supplier name', 'error');
      return;
    }
    setSupplierImportSaving(true);
    try {
      const wasNew = !findSupplierOption(buildSupplierOptions(suppliers), supplierImportMeta.supplier_name);
      const importSupplier = await ensureSupplierSaved(supplierImportMeta.supplier_name);
      if (wasNew) toast(`New supplier ${importSupplier} saved`);
      const result = await window.api.supplierImport.apply(
        selected.map((row) => {
          const cost = unitCost(row, supplierCostWithGst);
          return { ...row, purchase_rate: cost, rate: cost, supplier_name: importSupplier };
        }),
        { supplier_name: importSupplier },
      );
      if (!result?.success) {
        toast(result?.message || 'Import failed', 'error');
        return;
      }
      toast(`Imported ${result.total} items (${result.added} new, ${result.updated} updated)`);
      setSupplierImportOpen(false);
      setSupplierImportRows([]);
      load();
    } catch (error) {
      toast(error?.message || 'Import failed', 'error');
    } finally {
      setSupplierImportSaving(false);
    }
  }

  function changeSort(key) {
    if (sortKey === key) setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4 rounded-2xl bg-white p-5 shadow-card">
        <div className="min-w-[260px] flex-1">
          <Input label="Search Products" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, batch, supplier, or combination" />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700">Filter</label>
          <select
            className="rounded-md border border-slate-300 px-3 py-2 text-sm"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">All</option>
            <option value="low-stock">Low Stock</option>
            <option value="expiring-soon">Expiring Soon</option>
            <option value="expired">Expired</option>
          </select>
        </div>
        <div className="ml-auto flex items-center gap-3">
          {/* Auth status indicator */}
          {isAuthenticated ? (
            <button
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-full bg-green-50 border border-green-200 px-3 py-1.5 text-xs font-semibold text-green-700 transition hover:bg-green-100"
              title="Click to lock inventory editing"
            >
              <ShieldCheck size={14} />
              Lock
              <LogOut size={12} className="ml-0.5 opacity-60" />
            </button>
          ) : (
            <button
              onClick={() => requireAuth(() => {})}
              className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-3 py-1.5 text-xs font-semibold text-amber-700 transition hover:bg-amber-100"
              title="Click to enter passcode"
            >
              <Lock size={14} />
              Unlock
            </button>
          )}

          <Button variant="secondary" onClick={importDatabase}>
            <Upload size={16} className="mr-2" /> Restore Backup
          </Button>
          <Button variant="secondary" onClick={handleExportDatabase}>
            <Download size={16} className="mr-2" /> Export Backup
          </Button>
          <Button variant="secondary" onClick={openSupplierImport}>
            <FileUp size={16} className="mr-2" /> Import Supplier File
          </Button>
          <Button onClick={openAddModal}>
            <Plus size={16} className="mr-2" /> Add Stock
          </Button>
          <Button variant="success" onClick={openBulkModal}>
            <Layers size={16} className="mr-2" /> Bulk Add Stock
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl bg-white shadow-card">
        <div className="max-h-[68vh] overflow-auto">
          <table className="min-w-full text-sm">
            <thead className="sticky top-0 z-30 bg-slate-100 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                {[
                  ['name', 'Product Name'],
                  ['product_type', 'Type'],
                  ['rack_number', 'Rack #'],
                  ['batch', 'Batch'],
                  ['expiry', 'Expiry'],
                  ['mrp', 'MRP'],
                  ['stock_qty', 'Stock Qty'],
                  ['supplier_name', 'Supplier'],
                  ['created_at', 'Entry Date'],
                ].map(([key, label]) => (
                  <th key={key} className="cursor-pointer px-4 py-3" onClick={() => changeSort(key)}>
                    {label}
                  </th>
                ))}
                <th className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((item, index) => {
                const stock = getQuantityBreakdown(item.stock_qty, item.tablets_per_sheet, item.item_category);
                const nameKey = String(item.name || '').trim().toUpperCase();
                const batchCount = batchCountByName.get(nameKey) || 1;
                const combinationTokens = parseCombinations(item.combination);
                const viaCombination = matchedViaCombinationOnly(item);
                return (
                <tr
                  key={item.id}
                  className={index % 2 === 0 ? 'bg-white' : 'bg-slate-50'}
                  style={{ contentVisibility: 'auto', containIntrinsicSize: '64px' }}
                >
                  <td className="px-4 py-3 font-semibold text-slate-900">
                    <div className="flex flex-wrap items-center gap-2">
                      {getCategoryBadge(item.item_category || 'Medicine')}
                      <span>{item.name?.toUpperCase()}</span>
                      {batchCount > 1 && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-700"
                          title={`${batchCount} batches of this product`}
                        >
                          <Layers size={11} /> {batchCount} batches
                        </span>
                      )}
                      {viaCombination && (
                        <span
                          className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-800"
                          title="This medicine matched your search via its combination/salt"
                        >
                          via combination
                        </span>
                      )}
                    </div>
                    {combinationTokens.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {combinationTokens.map((token, tokenIdx) => (
                          <button
                            key={`${item.id}-cmb-${tokenIdx}`}
                            type="button"
                            className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-100 transition"
                            title={`Show all medicines with ${token}`}
                            onClick={() => setSearch(token)}
                          >
                            {token}
                          </button>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {item.item_category === 'Medicine' && item.product_type ? (
                      <span
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-700"
                        title={item.product_type}
                      >
                        {getProductTypeShortLabel(item.product_type)}
                      </span>
                    ) : (
                      <span className="text-slate-300">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">{item.rack_number}</td>
                  <td className="px-4 py-3">{item.batch}</td>
                  <td className={`px-4 py-3 ${isExpired(item.expiry) ? 'text-danger' : isExpiringWithin(item.expiry) ? 'text-warning' : ''}`}>
                    {item.expiry}
                  </td>
                  <td className="px-4 py-3">{formatCurrency(item.mrp)}</td>
                  <td className="px-4 py-3 font-semibold">
                    {stock.usesSheets ? (
                      <div className="flex flex-col gap-0.5">
                        <span className="text-slate-900">{stock.compact}</span>
                        <span className="text-xs font-medium text-indigo-600">
                          {stock.quantity} total tablets
                        </span>
                      </div>
                    ) : (
                      formatInventoryQty(item.stock_qty, item.tablets_per_sheet, item.item_category)
                    )}
                  </td>

                  <td className="px-4 py-3 truncate max-w-[150px]" title={item.supplier_name}>
                    {item.supplier_name?.[0] ? item.supplier_name : <span className="text-slate-300">—</span>}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-slate-600" title={item.created_at || ''}>
                    {item.created_at ? formatDate(item.created_at) : <span className="text-slate-300">—</span>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <div className="group relative">
                        <Button
                          variant="secondary"
                          className="px-3 py-2"
                          onClick={() => openEditModal(item)}
                        >
                          <Pencil size={14} />
                        </Button>
                        <div className="pointer-events-none absolute right-0 top-full z-20 mt-1 hidden min-w-[190px] rounded-xl border border-slate-200 bg-slate-950 px-3 py-2 text-left text-xs font-semibold text-white shadow-2xl group-hover:block">
                          <div className="mb-1 text-[10px] font-bold uppercase tracking-[0.2em] text-slate-300">
                            Purchase Cost
                          </div>
                          {getPurchaseCostLines(item).map((line) => (
                            <div key={line} className="leading-5 text-slate-100">
                              {line}
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="group relative">
                        <Button
                          variant="secondary"
                          className="px-3 py-2"
                          onClick={() => openAddBatchModal(item)}
                          title="Add another batch for this product"
                        >
                          <Copy size={14} />
                        </Button>
                        <div className="pointer-events-none absolute right-0 top-full z-20 mt-1 hidden min-w-[180px] rounded-xl border border-slate-200 bg-slate-950 px-3 py-2 text-left text-xs font-semibold text-white shadow-2xl group-hover:block">
                          Add another batch (same product, new batch/expiry/stock)
                        </div>
                      </div>
                      <Button variant="danger" className="px-3 py-2" onClick={() => remove(item.id)} title="Delete">
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </td>
                </tr>
                );
              })}
              {filtered.length > visibleRows.length && (
                <tr>
                  <td colSpan="10" className="px-4 py-4 text-center">
                    <div className="flex flex-wrap items-center justify-center gap-3 text-sm text-slate-500">
                      <span>
                        Showing {visibleRows.length} of {filtered.length} products
                      </span>
                      <Button
                        variant="secondary"
                        onClick={() => showMoreRows(visibleCount + ROWS_PER_PAGE)}
                      >
                        Show {Math.min(ROWS_PER_PAGE, filtered.length - visibleRows.length)} more
                      </Button>
                      <Button variant="secondary" onClick={() => showMoreRows(filtered.length)}>
                        Show all
                      </Button>
                    </div>
                  </td>
                </tr>
              )}
              {!filtered.length && (
                <tr>
                  <td colSpan="10" className="px-4 py-12 text-center text-slate-500">
                    {searchTokens.length > 0 ? (
                      <>
                        <div className="font-semibold text-slate-700">
                          No products match "{debouncedSearch}".
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          Tip: Searching by combination only works if each medicine's
                          <span className="font-semibold"> Combination(s) </span>
                          field is filled in. Edit a medicine to add its salt(s),
                          e.g. "Paracetamol 500, Caffeine 30".
                        </div>
                      </>
                    ) : (
                      'No products found for the current filters.'
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={modalOpen}
        title={editingId ? `Edit ${itemCategory}` : `Add ${itemCategory}`}
        onClose={() => { setModalOpen(false); }}
        footer={
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={() => { setModalOpen(false); }}>
              Cancel
            </Button>
            <Button type="button" onClick={submit}>
              {editingId ? `Update ${itemCategory}` : `Add ${itemCategory}`}
            </Button>
          </div>
        }
      >
        <form ref={formRef} id="medicine-form" className="grid gap-4 md:grid-cols-2" onSubmit={submit}>
          <div className="col-span-2 flex gap-4 bg-slate-50 p-3 rounded-lg border border-slate-200">
            {['Medicine', 'General', 'Surgical'].map((cat) => (
              <label key={cat} className="flex items-center gap-2 text-sm font-medium text-slate-700 cursor-pointer text-base">
                <input
                  type="radio"
                  name="itemCategory"
                  value={cat}
                  checked={itemCategory === cat}
                  onChange={(e) => setItemCategory(e.target.value)}
                  className="accent-primary w-4 h-4"
                />
                {cat}
              </label>
            ))}
          </div>



          {[
            ['name', 'Product Name *'],
            ['rack_number', 'Rack Number'],
            ['batch', 'Batch No'],
            ['expiry', 'Expiry Date *'],
            ['mrp', 'MRP (₹) *'],
            [
              'purchase_cost_input',
              itemCategory === 'Medicine'
                ? Number(form.tablets_per_sheet || 0) > 0
                  ? 'Purchase Cost Per Sheet (₹) *'
                  : 'Purchase Cost Per Tablet (₹) *'
                : 'Purchase Cost Per Quantity (₹) *',
            ],
            ['stock_qty', itemCategory === 'Medicine' ? 'Stock Quantity (Total Tablets) *' : 'Stock Quantity *'],
          ].map(([key, label]) => (
            <Input
              key={key}
              label={label}
              type={['mrp', 'purchase_cost_input', 'stock_qty'].includes(key) ? 'number' : 'text'}
              value={form[key]}
              required={['name', 'mrp', 'purchase_cost_input', 'stock_qty'].includes(key)}
              min={['mrp', 'purchase_cost_input', 'stock_qty'].includes(key) ? 0 : undefined}
              step={['mrp', 'purchase_cost_input'].includes(key) ? '0.01' : ['stock_qty'].includes(key) ? '1' : undefined}
              onFocus={key === 'mrp' ? (e) => e.target.select() : undefined}
              onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))}
            />
          ))}

          {itemCategory === 'Medicine' && (
            <Input
              label="Tablets per Sheet (0 = N/A)"
              type="number"
              value={form.tablets_per_sheet || ''}
              min={0}
              step={1}
              onChange={(e) => setForm((prev) => ({ ...prev, tablets_per_sheet: e.target.value }))}
            />
          )}

          {itemCategory === 'Medicine' && (
            <Input
              as="select"
              label="Product Type"
              value={form.product_type || 'Ethical'}
              onChange={(e) => setForm((prev) => ({ ...prev, product_type: e.target.value }))}
            >
              <option value="Ethical">Ethical</option>
              <option value="Generic">Generic</option>
            </Input>
          )}

          <SupplierPicker
            value={form.supplier_name || ''}
            onChange={(supplier_name) => setForm((prev) => ({ ...prev, supplier_name }))}
            options={supplierOptions}
            onSupplierAdded={handleSupplierAdded}
            toast={toast}
            hint={editingId ? undefined : 'Shows up under this distributor on the Distributors page'}
          />

          <div className="md:col-span-2">
            <Input
              label="Combination(s) — separate with commas"
              value={form.combination || ''}
              placeholder="e.g. Paracetamol 500, Caffeine 30"
              onChange={(e) => setForm((prev) => ({ ...prev, combination: e.target.value }))}
            />
            {parseCombinations(form.combination).length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {parseCombinations(form.combination).map((token, idx) => (
                  <span
                    key={`combo-preview-${idx}`}
                    className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-700"
                  >
                    {token}
                  </span>
                ))}
                <span className="text-xs text-slate-400">
                  Search by any of these to find alternative medicines.
                </span>
              </div>
            )}
          </div>

          {itemCategory === 'Medicine' && Number(form.tablets_per_sheet) > 0 && Number(form.stock_qty) > 0 && (
            <div className="md:col-span-2 rounded-lg bg-indigo-50 border border-indigo-200 px-4 py-3 text-sm text-indigo-800">
              <span className="font-semibold">Stock preview: </span>
              {formatInventoryQty(form.stock_qty, form.tablets_per_sheet, itemCategory)}
              <span className="text-indigo-500 ml-1">total tablets</span>
            </div>
          )}

          {itemCategory === 'Medicine' && Number(form.tablets_per_sheet) > 0 && form.purchase_cost_input !== '' && (
            <div className="md:col-span-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              <span className="font-semibold">Purchase cost preview: </span>
              {formatCurrency(form.purchase_cost_input)} per sheet
              <span className="mx-2 text-emerald-400">•</span>
              {formatCurrency(getStoredPurchaseRate(form, itemCategory))} per tablet
            </div>
          )}
        </form>

      </Modal>

      <Modal
        open={bulkModalOpen}
        title="Bulk Add Stock"
        viewportInset={5}
        onClose={() => { if (!bulkSaving) { setBulkActiveProductRow(null); setBulkModalOpen(false); } }}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold text-slate-500">
              {getFilledBulkRows().length} product rows ready
            </div>
            <div className="flex gap-3">
              <Button type="button" variant="secondary" disabled={bulkSaving} onClick={() => setBulkModalOpen(false)}>
                Cancel
              </Button>
              <Button type="button" disabled={bulkSaving} onClick={submitBulk}>
                {bulkSaving ? 'Saving...' : 'Add All Products'}
              </Button>
            </div>
          </div>
        }
      >
        <div className="flex h-full min-h-0 flex-col gap-4">
          <div className="grid shrink-0 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-3">
            <SupplierPicker
              value={bulkSupplierName}
              onChange={setBulkSupplierName}
              options={supplierOptions}
              onSupplierAdded={handleSupplierAdded}
              toast={toast}
            />
            <Input
              as="select"
              label="Category"
              value={bulkItemCategory}
              onChange={(e) => setBulkItemCategory(e.target.value)}
            >
              <option value="Medicine">Medicine</option>
              <option value="General">General</option>
              <option value="Surgical">Surgical</option>
            </Input>
            <div className="flex items-end gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => addBulkRows(1)}>
                <Plus size={16} className="mr-2" /> Add Row
              </Button>
              <Button type="button" variant="secondary" className="flex-1" onClick={() => addBulkRows(5)}>
                <Plus size={16} className="mr-2" /> Add 5 Rows
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden rounded-lg border border-slate-200">
            <table className="w-full table-fixed text-xs">
              <thead className="bg-slate-100 text-left text-[10px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className={`${BULK_CELL} w-[3%]`}>#</th>
                  <th className={`${BULK_CELL} w-[15%]`}>Product *</th>
                  <th className={`${BULK_CELL} w-[5%]`}>Rack</th>
                  <th className={`${BULK_CELL} w-[7%]`}>Batch</th>
                  <th className={`${BULK_CELL} w-[6%]`}>Expiry</th>
                  <th className={`${BULK_CELL} w-[6%]`}>MRP *</th>
                  <th className={`${BULK_CELL} w-[7%]`}>Cost *</th>
                  <th className={`${BULK_CELL} w-[5%]`}>Stock *</th>
                  {bulkItemCategory === 'Medicine' && (
                    <>
                      <th className={`${BULK_CELL} w-[6%]`}>Tabs</th>
                      <th className={`${BULK_CELL} w-[6%]`}>Type</th>
                    </>
                  )}
                  <th className={BULK_CELL}>Combo</th>
                  <th className={`${BULK_CELL} w-[4%]`}></th>
                </tr>
              </thead>
              <tbody>
                {bulkRows.map((row, index) => (
                  <tr key={`bulk-row-${index}`} className={index % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                    <td className={`${BULK_CELL} font-semibold text-slate-500`}>{index + 1}</td>
                    <td className={BULK_CELL}>
                      <BulkProductNameInput
                        value={row.name}
                        rowIndex={index}
                        activeRowIndex={bulkActiveProductRow}
                        onFocusRow={setBulkActiveProductRow}
                        onChange={(name) => updateBulkRow(index, { name })}
                        onSelectProduct={(item) => applyBulkProductSuggestion(index, item)}
                        columnKeys={bulkColumnKeys}
                        rowCount={bulkRows.length}
                        catalog={medicines}
                      />
                    </td>
                    <td className={BULK_CELL}>
                      <input
                        id={`bulk-cell-${index}-rack_number`}
                        className={BULK_INPUT}
                        value={row.rack_number}
                        onChange={(e) => updateBulkRow(index, { rack_number: e.target.value })}
                        onKeyDown={(e) => handleBulkNavigate(e, index, 'rack_number')}
                      />
                    </td>
                    <td className={BULK_CELL}>
                      <input
                        id={`bulk-cell-${index}-batch`}
                        className={BULK_INPUT}
                        value={row.batch}
                        onChange={(e) => updateBulkRow(index, { batch: e.target.value })}
                        onKeyDown={(e) => handleBulkNavigate(e, index, 'batch')}
                      />
                    </td>
                    <td className={BULK_CELL}>
                      <input
                        id={`bulk-cell-${index}-expiry`}
                        className={BULK_INPUT}
                        placeholder="MM/YY"
                        value={row.expiry}
                        onChange={(e) => updateBulkRow(index, { expiry: e.target.value })}
                        onKeyDown={(e) => handleBulkNavigate(e, index, 'expiry')}
                      />
                    </td>
                    <td className={BULK_CELL}>
                      <input
                        id={`bulk-cell-${index}-mrp`}
                        type="number"
                        min="0"
                        step="0.01"
                        className={BULK_INPUT}
                        value={row.mrp}
                        onChange={(e) => updateBulkRow(index, { mrp: e.target.value })}
                        onKeyDown={(e) => handleBulkNavigate(e, index, 'mrp')}
                      />
                    </td>
                    <td className={BULK_CELL}>
                      <input
                        id={`bulk-cell-${index}-purchase_cost_input`}
                        type="number"
                        min="0"
                        step="0.01"
                        className={BULK_INPUT}
                        value={row.purchase_cost_input}
                        onChange={(e) => updateBulkRow(index, { purchase_cost_input: e.target.value })}
                        onKeyDown={(e) => handleBulkNavigate(e, index, 'purchase_cost_input')}
                      />
                    </td>
                    <td className={BULK_CELL}>
                      <input
                        id={`bulk-cell-${index}-stock_qty`}
                        type="number"
                        min="0"
                        step="1"
                        className={BULK_INPUT}
                        value={row.stock_qty}
                        onChange={(e) => updateBulkRow(index, { stock_qty: e.target.value })}
                        onKeyDown={(e) => handleBulkNavigate(e, index, 'stock_qty')}
                      />
                    </td>
                    {bulkItemCategory === 'Medicine' && (
                      <>
                        <td className={BULK_CELL}>
                          <input
                            id={`bulk-cell-${index}-tablets_per_sheet`}
                            type="number"
                            min="0"
                            step="1"
                            className={BULK_INPUT}
                            value={row.tablets_per_sheet}
                            onChange={(e) => updateBulkRow(index, { tablets_per_sheet: e.target.value })}
                            onKeyDown={(e) => handleBulkNavigate(e, index, 'tablets_per_sheet')}
                          />
                        </td>
                        <td className={BULK_CELL}>
                          <select
                            id={`bulk-cell-${index}-product_type`}
                            className={BULK_INPUT}
                            value={row.product_type || 'Ethical'}
                            onChange={(e) => updateBulkRow(index, { product_type: e.target.value })}
                            onKeyDown={(e) => handleBulkNavigate(e, index, 'product_type')}
                          >
                            <option value="Ethical">Ethical</option>
                            <option value="Generic">Generic</option>
                          </select>
                        </td>
                      </>
                    )}
                    <td className={BULK_CELL}>
                      <input
                        id={`bulk-cell-${index}-combination`}
                        className={BULK_INPUT}
                        placeholder="Salt names"
                        value={row.combination}
                        onChange={(e) => updateBulkRow(index, { combination: e.target.value })}
                        onKeyDown={(e) => handleBulkNavigate(e, index, 'combination')}
                      />
                    </td>
                    <td className={`${BULK_CELL} text-right`}>
                      <Button
                        type="button"
                        variant="danger"
                        className="px-2 py-1"
                        onClick={() => removeBulkRow(index)}
                        title="Remove row"
                      >
                        <Trash2 size={12} />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>

      <Modal
        open={supplierImportOpen}
        title="Confirm Supplier Stock Import"
        viewportInset={4}
        onClose={() => { if (!supplierImportSaving) setSupplierImportOpen(false); }}
        footer={
          <>
          <div className="mb-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b border-slate-200 pb-3">
            <div className="flex flex-wrap items-end gap-4 text-xs font-semibold text-slate-600">
              <label className="w-28">
                Extra disc % for all
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  className={`${BULK_INPUT} mt-1`}
                  placeholder="e.g. 6"
                  onChange={(e) => {
                    const discount_percent = e.target.value;
                    if (discount_percent === '') return;
                    setSupplierImportRows((prev) => prev.map((row) => ({ ...row, discount_percent })));
                  }}
                />
              </label>
              <label className="w-28">
                GST % for all
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  className={`${BULK_INPUT} mt-1`}
                  placeholder="e.g. 5"
                  onChange={(e) => {
                    const gst_percent = e.target.value;
                    if (gst_percent === '') return;
                    setSupplierImportRows((prev) => prev.map((row) => ({ ...row, gst_percent })));
                  }}
                />
              </label>
              <label className="w-28">
                Bill total (₹)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className={`${BULK_INPUT} mt-1`}
                  placeholder="From the printed bill"
                  value={supplierBillTotal}
                  onChange={(e) => setSupplierBillTotal(e.target.value)}
                />
              </label>
              <label className="flex items-center gap-2 pb-1.5">
                <input
                  type="checkbox"
                  checked={supplierCostWithGst}
                  onChange={(e) => setSupplierCostWithGst(e.target.checked)}
                />
                GST in Cost &amp; Margin
              </label>
            </div>
            <div className="flex flex-wrap items-end gap-5 text-right text-sm">
              {[
                ['Sub total', supplierImportTotals.gross],
                ['Disc.', -supplierImportTotals.discount],
                ['Taxable', supplierImportTotals.taxable],
                ['CGST', supplierImportTotals.cgst],
                ['SGST', supplierImportTotals.sgst],
                ['Round off', supplierImportTotals.roundOff],
              ].map(([label, value]) => (
                <div key={label}>
                  <div className="text-xs text-slate-500">{label}</div>
                  <div className="font-semibold text-slate-800">{formatCurrency(value)}</div>
                </div>
              ))}
              <div>
                <div className="text-xs font-bold text-slate-600">NET AMOUNT</div>
                <div className="text-xl font-bold text-slate-900">{formatCurrency(supplierImportTotals.payable)}</div>
              </div>
              {supplierBillCheck ? (
                <div className={`rounded-lg px-3 py-2 font-bold ${supplierBillCheck.matches ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>
                  {supplierBillCheck.matches
                    ? 'Matches the bill'
                    : `Bill is ${formatCurrency(Math.abs(supplierBillCheck.difference))} ${supplierBillCheck.difference > 0 ? 'higher' : 'lower'}`}
                </div>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold text-slate-500">
              {supplierImportRows.filter((r) => r.selected !== false).length} of {supplierImportRows.length} selected
              {supplierImportMeta.file_name ? ` · ${supplierImportMeta.file_name}` : ''}
              {supplierImportMeta.format === 'marg'
                ? ' · Marg invoice'
                : supplierImportMeta.format ? ` · ${String(supplierImportMeta.format).toUpperCase()}` : ''}
              {supplierImportMeta.format === 'marg' && supplierImportMeta.strategy ? ` · ${supplierImportMeta.strategy}` : ''}
            </div>
            <div className="flex gap-3">
              <Button type="button" variant="secondary" disabled={supplierImportSaving} onClick={() => setSupplierImportOpen(false)}>
                Cancel
              </Button>
              <Button type="button" disabled={supplierImportSaving} onClick={confirmSupplierImport}>
                {supplierImportSaving ? 'Importing...' : 'Confirm & Push to Inventory'}
              </Button>
            </div>
          </div>
          </>
        }
      >
        <div className="flex h-full min-h-0 flex-col gap-4">
          <div className="grid shrink-0 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-3">
            <SupplierPicker
              value={supplierImportMeta.supplier_name}
              onChange={(supplier_name) => {
                setSupplierImportMeta((prev) => ({ ...prev, supplier_name }));
                setSupplierImportRows((prev) => prev.map((row) => ({ ...row, supplier_name })));
              }}
              options={supplierOptions}
              onSupplierAdded={handleSupplierAdded}
              toast={toast}
              required
              hint="Prefilled from the file. Pick another distributor or add a new one."
            />
            <div className="flex items-end">
              <Button
                type="button"
                variant="secondary"
                className="w-full"
                onClick={() => setSupplierImportRows((prev) => prev.map((row) => ({ ...row, selected: true })))}
              >
                Select All
              </Button>
            </div>
            <div className="flex items-end">
              <Button
                type="button"
                variant="secondary"
                className="w-full"
                onClick={() => setSupplierImportRows((prev) => prev.map((row) => ({ ...row, selected: false })))}
              >
                Clear Selection
              </Button>
            </div>
          </div>

          {supplierImportRows[0]?.name ? (
            <div className="shrink-0 space-y-2">
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
                <span className="font-bold">Read {supplierImportRows.length} medicines from this file.</span>
                {' '}Check the values against the invoice and edit any field before confirming.
                {' '}First row: <span className="font-semibold">{supplierImportRows[0].name}</span>
                {supplierImportRows[0].batch ? ` · Batch ${supplierImportRows[0].batch}` : ''}
                {supplierImportRows[0].expiry ? ` · Exp ${supplierImportRows[0].expiry}` : ''}
                {supplierImportRows[0].stock_qty != null ? ` · Qty ${supplierImportRows[0].stock_qty}` : ''}
                {supplierImportRows[0].mrp ? ` · MRP ${supplierImportRows[0].mrp}` : ''}
              </div>
              {supplierImportReviewCount > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  <span>
                    <span className="font-bold">{supplierImportReviewCount} row{supplierImportReviewCount === 1 ? '' : 's'} need a closer look.</span>
                    {' '}Something was missing or looked odd - the Check column says what. Nothing is saved until you confirm.
                  </span>
                  <label className="flex items-center gap-2 font-semibold">
                    <input
                      type="checkbox"
                      checked={supplierImportReviewOnly}
                      onChange={(e) => setSupplierImportReviewOnly(e.target.checked)}
                    />
                    Show only these rows
                  </label>
                </div>
              ) : (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-900">
                  Every row came through with a batch, expiry, MRP and cost. Still worth a quick look before confirming.
                </div>
              )}
            </div>
          ) : null}

          <div className="min-h-[340px] flex-1 overflow-auto rounded-lg border border-slate-200">
            <table className="min-w-[1400px] w-full text-xs">
              <thead className="sticky top-0 z-10 bg-slate-100 text-left text-[10px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="sticky left-0 z-20 bg-slate-100 px-2 py-2">Use</th>
                  <th className="px-2 py-2">#</th>
                  <th className="sticky left-8 z-20 min-w-[180px] bg-slate-100 px-2 py-2">Product *</th>
                  <th className="min-w-[150px] px-2 py-2">Check</th>
                  <th className="min-w-[70px] px-2 py-2">Rack</th>
                  <th className="min-w-[90px] px-2 py-2">Batch</th>
                  <th className="min-w-[70px] px-2 py-2">Expiry</th>
                  <th className="min-w-[80px] px-2 py-2">MRP</th>
                  <th className="min-w-[70px] px-2 py-2" title="Total received, including free goods">Qty *</th>
                  <th className="min-w-[60px] px-2 py-2">Free</th>
                  <th className="min-w-[80px] px-2 py-2" title="Distributor's rate before the extra discount">Rate</th>
                  <th className="min-w-[70px] px-2 py-2">Extra Disc %</th>
                  <th className="min-w-[60px] px-2 py-2">GST %</th>
                  <th className="min-w-[90px] px-2 py-2" title="Rate × billed qty − extra discount + GST">Final Amount</th>
                  <th className="min-w-[80px] px-2 py-2" title="Per unit, after the extra discount">Cost</th>
                  <th className="min-w-[70px] px-2 py-2">Margin %</th>
                  <th className="min-w-[70px] px-2 py-2">Pack</th>
                  <th className="min-w-[90px] px-2 py-2">HSN</th>
                  <th className="min-w-[70px] px-2 py-2">Tabs</th>
                  <th className="min-w-[90px] px-2 py-2">Type</th>
                  <th className="min-w-[100px] px-2 py-2">Category</th>
                  <th className="min-w-[140px] px-2 py-2">Combo</th>
                  <th className="min-w-[70px] px-2 py-2">Low</th>
                  <th className="min-w-[90px] px-2 py-2">Result</th>
                </tr>
              </thead>
              <tbody>
                {supplierImportRows
                  .map((row, index) => ({ row, index }))
                  .filter(({ row }) => !supplierImportReviewOnly || row.needs_review)
                  .map(({ row, index }) => {
                  const rowBg = row.selected === false
                    ? 'bg-slate-100'
                    : row.needs_review
                      ? 'bg-amber-50'
                      : index % 2 === 0 ? 'bg-white' : 'bg-slate-50';
                  return (
                    <tr key={`import-row-${index}`} className={`${rowBg} ${row.selected === false ? 'opacity-60' : ''}`}>
                      <td className={`sticky left-0 z-10 px-2 py-1.5 ${rowBg}`}>
                        <input
                          type="checkbox"
                          checked={row.selected !== false}
                          onChange={(e) => updateSupplierImportRow(index, { selected: e.target.checked })}
                        />
                      </td>
                      <td className="px-2 py-1.5 font-semibold text-slate-500">{index + 1}</td>
                      <td className={`sticky left-8 z-10 min-w-[180px] px-2 py-1.5 ${rowBg}`}>
                        <input
                          className={`${BULK_INPUT} font-semibold`}
                          value={row.name || ''}
                          onChange={(e) => updateSupplierImportRow(index, { name: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5 align-top">
                        {row.needs_review ? (
                          <span
                            className="block text-[10px] font-semibold leading-snug text-amber-800"
                            title={(row.warnings || []).join('\n')}
                          >
                            {(row.warnings || []).join(' · ') || 'Check this row'}
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold text-emerald-700">Looks complete</span>
                        )}
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={BULK_INPUT}
                          value={row.rack_number || ''}
                          onChange={(e) => updateSupplierImportRow(index, { rack_number: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={BULK_INPUT}
                          value={row.batch || ''}
                          onChange={(e) => updateSupplierImportRow(index, { batch: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={BULK_INPUT}
                          placeholder="MM/YY"
                          value={row.expiry || ''}
                          onChange={(e) => updateSupplierImportRow(index, { expiry: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className={BULK_INPUT}
                          value={row.mrp ?? ''}
                          onChange={(e) => updateSupplierImportRow(index, { mrp: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          className={BULK_INPUT}
                          value={row.stock_qty ?? ''}
                          onChange={(e) => updateSupplierImportRow(index, { stock_qty: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          className={BULK_INPUT}
                          value={row.free_qty ?? ''}
                          onChange={(e) => updateSupplierImportRow(index, { free_qty: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className={BULK_INPUT}
                          value={row.bill_rate ?? ''}
                          onChange={(e) => updateSupplierImportRow(index, { bill_rate: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.01"
                          className={BULK_INPUT}
                          value={row.discount_percent ?? ''}
                          onChange={(e) => updateSupplierImportRow(index, { discount_percent: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.01"
                          className={BULK_INPUT}
                          value={row.gst_percent ?? ''}
                          onChange={(e) => updateSupplierImportRow(index, { gst_percent: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right font-bold text-slate-900">{formatCurrency(purchaseLine(row).total)}</td>
                      <td className="px-2 py-1.5 text-right font-semibold text-slate-700">{formatCurrency(unitCost(row, supplierCostWithGst))}</td>
                      <td className="px-2 py-1.5 text-center font-semibold text-slate-700">
                        {(() => {
                          const mrp = Number(row.mrp) || 0;
                          const cost = unitCost(row, supplierCostWithGst);
                          if (mrp <= 0) return <span className="text-slate-400">—</span>;
                          const pct = ((mrp - cost) / mrp) * 100;
                          const tone = pct < 0 ? 'text-rose-600' : pct < 15 ? 'text-amber-700' : 'text-emerald-700';
                          return <span className={tone}>{pct.toFixed(1)}%</span>;
                        })()}
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={BULK_INPUT}
                          value={row.pack || ''}
                          onChange={(e) => updateSupplierImportRow(index, { pack: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={BULK_INPUT}
                          value={row.hsn_code || ''}
                          onChange={(e) => updateSupplierImportRow(index, { hsn_code: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          className={BULK_INPUT}
                          value={row.tablets_per_sheet ?? ''}
                          onChange={(e) => updateSupplierImportRow(index, { tablets_per_sheet: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <select
                          className={BULK_INPUT}
                          value={row.product_type || 'Ethical'}
                          onChange={(e) => updateSupplierImportRow(index, { product_type: e.target.value })}
                        >
                          <option value="Ethical">Ethical</option>
                          <option value="Generic">Generic</option>
                        </select>
                      </td>
                      <td className="px-2 py-1.5">
                        <select
                          className={BULK_INPUT}
                          value={row.item_category || 'Medicine'}
                          onChange={(e) => updateSupplierImportRow(index, { item_category: e.target.value })}
                        >
                          <option value="Medicine">Medicine</option>
                          <option value="General">General</option>
                          <option value="Surgical">Surgical</option>
                        </select>
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={BULK_INPUT}
                          placeholder="Salt names"
                          value={row.combination || ''}
                          onChange={(e) => updateSupplierImportRow(index, { combination: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          className={BULK_INPUT}
                          value={row.reorder_level ?? ''}
                          onChange={(e) => updateSupplierImportRow(index, { reorder_level: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            row.action === 'update'
                              ? 'bg-amber-100 text-amber-800'
                              : row.action === 'add_batch'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-emerald-100 text-emerald-800'
                          }`}
                          title={row.match_label}
                        >
                          {row.action === 'update' ? 'UPDATE' : row.action === 'add_batch' ? 'NEW BATCH' : 'NEW'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>

      {/* Login Modal */}
      <LoginModal
        open={loginOpen}
        onClose={() => {
          setLoginOpen(false);
          pendingAction.current = null;
        }}
        onAuthenticated={handleAuthenticated}
        toast={toast}
      />
    </div>
  );
}
