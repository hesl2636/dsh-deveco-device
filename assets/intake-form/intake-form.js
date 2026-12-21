(function () {
  'use strict';
  var CFG = window.__INTAKE__ || {};
  var PREFILL = CFG.defaults || {};
  var PREFILL_SRC = CFG.sources || {};
  var DETECTED = CFG.detected || {};
  var EXPIRES_AT = Number(CFG.expiresAt) || 0;
  var SCHEMA = null;
  var TIERS = [];
  var TASK_TYPES = [];
  var TOOLCHAIN_KINDS = [];
  var FLASH_METHODS = [];
  var LOG_SOURCES = [];
  var GROUPS = [];

  var state = {
    values: {},
    sources: {},
    touched: {},
    isDefault: {},
    submitted: false
  };

  function $(id) { return document.getElementById(id); }
  function txt(el, s) { el.textContent = s == null ? '' : String(s); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function srcLabel(src) {
    var map = {
      project_md: 'PROJECT.md', detected: '自动探测', case_library: '案例库',
      llm_knowledge: 'LLM 知识', user_input: '手工填写'
    };
    return map[src] || src;
  }

  // ── 初始值：预填 > 字段默认 ──
  function initValues() {
    GROUPS.forEach(function (g) {
      g.fields.forEach(function (f) {
        var fromPrefill = PREFILL[f.key] !== undefined && PREFILL[f.key] !== null && PREFILL[f.key] !== '';
        var v = fromPrefill ? PREFILL[f.key] : '';
        if (!fromPrefill) {
          if (f.key === 'solution_tier') v = ''; // 由 RAM 推导
          else if (f.default !== undefined) {
            v = f.default;
            if (v !== '') state.isDefault[f.key] = true;
          }
        }
        if (f.type === 'number') v = v === '' ? '' : String(v);
        state.values[f.key] = v;
        if (fromPrefill) {
          // 来源由调用方标注；未标注就不显示徽标（不臆造「自动探测」）
          if (PREFILL_SRC[f.key]) state.sources[f.key] = PREFILL_SRC[f.key];
        }
      });
    });
    // 当前仅支持 L0；即使旧 PROJECT.md 预填 L1/L2 也收敛到 L0
    if (PREFILL.system_level !== 'L0') state.isDefault.system_level = true;
    state.values.system_level = 'L0';
    // 工具链：按预填值推断下拉分类；非标准值走「其他」并回填自定义输入框
    var tv = state.values.toolchain;
    if (tv) {
      if (tv === 'arm-none-eabi-gcc') {
        state.values.toolchain_kind = 'arm';
      } else if (tv === 'riscv32-unknown-elf-gcc') {
        state.values.toolchain_kind = 'riscv32';
      } else {
        state.values.toolchain_kind = 'other';
        state.values.toolchain_custom = tv;
      }
    }
    // 仅 XTS 任务默认复用已有工程（显式预填 adapt_mode 时尊重预填）
    if (state.values.task_type === 'xts' && PREFILL.adapt_mode === undefined) {
      state.values.adapt_mode = 'reuse';
    }
    // 下拉 + “其他” 通用控件：按预填值推断分类，非标准值回填自定义输入框
    GROUPS.forEach(function (g) {
      g.fields.forEach(function (f) {
        if (f.type !== 'select-custom') return;
        var val = state.values[f.key];
        if (!val) return;
        var known = resolveOptions(f).some(function (o) { return o.value === val && o.value !== 'other'; });
        if (known) {
          state.values[f.key + '_kind'] = val;
        } else {
          state.values[f.key + '_kind'] = 'other';
          state.values[f.key + '_custom'] = val;
        }
      });
    });
    // 芯片 SDK：只接受路径/URL，历史 "none" 视为未填
    if (String(state.values.chip_sdk_source || '') === 'none') {
      state.values.chip_sdk_source = '';
      delete state.isDefault.chip_sdk_source;
      delete state.sources.chip_sdk_source;
    }
    // 板级名默认跟随产品名；用户手动改过后不再覆盖
    if (!state.values.board_name && state.values.product_name && PREFILL.board_name === undefined) {
      state.values.board_name = state.values.product_name;
    }
    // 探测到的 PRODUCTS 为空且给了 reuse 也保留原值
    var ram = Number(state.values.ram_size);
    var selectedTier = null;
    TIERS.forEach(function (t) { if (t.value === state.values.solution_tier) selectedTier = t; });
    if (state.values.solution_tier && ((selectedTier && selectedTier.disabled) || tierKb(state.values.solution_tier) > ram)) {
      // 预填档位暂未支持或超过物理 RAM 时丢弃，避免一打开就是非法选择
      state.values.solution_tier = '';
      delete state.sources.solution_tier;
      delete state.isDefault.solution_tier;
    }
    if (!state.values.solution_tier && ram >= 32) {
      state.values.solution_tier = defaultTierFor(ram);
      if (state.values.solution_tier) state.isDefault.solution_tier = true;
    }
    // 注意：芯片规格/工具链等值只来自调用方 defaults（用户输入 / 模型知识 / SDK / PROJECT.md），
    // 问卷自身不做环境探测预填，避免把与本芯片无关的通用信息带进 TaskContext。
  }

  function defaultTierFor(ramKb) {
    var best = '';
    var bestKb = 0;
    TIERS.forEach(function (t) {
      if (t.disabled) return;
      if (t.kb <= ramKb && t.kb > bestKb) { best = t.value; bestKb = t.kb; }
    });
    return best;
  }
  function tierKb(v) {
    var found = 0;
    TIERS.forEach(function (t) { if (t.value === v) found = t.kb; });
    return found;
  }
  function allowedTiers() {
    var ram = Number(state.values.ram_size);
    // 还没填 RAM 时不禁用档位（避免“RAM 显示 64 但一个都选不了”的误解）；提交时再校验收窄
    if (!ram || ram <= 0) return TIERS.filter(function (t) { return !t.disabled; }).map(function (t) { return t.value; });
    return TIERS.filter(function (t) { return !t.disabled && t.kb <= ram; }).map(function (t) { return t.value; });
  }

  // ── 渲染 ──
  function render() {
    var host = $('groups');
    GROUPS.forEach(function (g) {
      var sec = el('section', 'card');
      var head = el('div', 'card-head');
      head.appendChild(el('span', 'idx', g.id));
      head.appendChild(el('h3', null, g.title));
      sec.appendChild(head);
      var body = el('div', 'card-body');
      g.fields.forEach(function (f) { body.appendChild(renderField(f)); });
      sec.appendChild(body);
      host.appendChild(sec);
    });
    refresh();
    bindEvents();
  }

  function renderField(f) {
    var wrap = el('div', 'field');
    wrap.dataset.key = f.key;
    if (f.visibleWhen) wrap.dataset.conditional = '1';

    var head = el('div', 'field-head');
    var label = el('label', 'name', f.label);
    label.htmlFor = 'f_' + f.key;
    head.appendChild(label);
    head.appendChild(el('span', 'key mono', f.key));
    var badge = el('span', 'badge opt', '可选');
    badge.dataset.role = 'badge';
    head.appendChild(badge);
    var srcBadge = el('span', 'badge src hidden', '');
    srcBadge.dataset.role = 'srcbadge';
    srcBadge.style.display = 'none';
    head.appendChild(srcBadge);
    wrap.appendChild(head);

    wrap.appendChild(renderControl(f));

    if (f.hint) {
      var hint = el('p', 'hint');
      hint.innerHTML = f.hint;
      wrap.appendChild(hint);
    }
    var err = el('div', 'err');
    err.dataset.role = 'err';
    wrap.appendChild(err);
    return wrap;
  }

  function renderControl(f) {
    var v = state.values[f.key];
    if (f.type === 'select') {
      var sel = document.createElement('select');
      sel.id = 'f_' + f.key;
      sel.dataset.key = f.key;
      var empty = document.createElement('option');
      empty.value = '';
      empty.textContent = '请选择…';
      sel.appendChild(empty);
      resolveOptions(f).forEach(function (o) {
        var opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label + (o.desc ? ' — ' + o.desc : '');
        sel.appendChild(opt);
      });
      setSelectValue(sel, v);
      return sel;
    }
    if (f.type === 'toolchain') {
      var box = el('div');
      var tsel = document.createElement('select');
      tsel.id = 'f_' + f.key;
      tsel.dataset.key = 'toolchain_kind';
      var emptyOpt = document.createElement('option');
      emptyOpt.value = '';
      emptyOpt.textContent = '请选择…';
      tsel.appendChild(emptyOpt);
      resolveOptions(f).forEach(function (o) {
        var opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label + (o.desc ? ' — ' + o.desc : '');
        tsel.appendChild(opt);
      });
      setSelectValue(tsel, state.values.toolchain_kind || '');
      box.appendChild(tsel);
      var custom = document.createElement('input');
      custom.type = 'text';
      custom.id = 'f_' + f.key + '_custom';
      custom.dataset.key = 'toolchain_custom';
      custom.placeholder = f.customPlaceholder || 'e.g. my-custom-elf-gcc';
      custom.style.marginTop = '8px';
      custom.style.display = state.values.toolchain_kind === 'other' ? '' : 'none';
      custom.value = state.values.toolchain_custom || '';
      box.appendChild(custom);
      return box;
    }
    if (f.type === 'static') {
      var staticBox = el('div', 'static-value', f.display || String(v == null ? '' : v));
      return staticBox;
    }
    if (f.type === 'select-custom') {
      var scBox = el('div');
      var scSel = document.createElement('select');
      scSel.id = 'f_' + f.key;
      scSel.dataset.key = f.key + '_kind';
      var scEmpty = document.createElement('option');
      scEmpty.value = '';
      scEmpty.textContent = '请选择…';
      scSel.appendChild(scEmpty);
      resolveOptions(f).forEach(function (o) {
        var opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label + (o.desc ? ' — ' + o.desc : '');
        scSel.appendChild(opt);
      });
      setSelectValue(scSel, state.values[f.key + '_kind'] || '');
      scBox.appendChild(scSel);
      var scCustom = document.createElement('input');
      scCustom.type = 'text';
      scCustom.id = 'f_' + f.key + '_custom';
      scCustom.dataset.key = f.key + '_custom';
      scCustom.placeholder = f.customPlaceholder || 'e.g. 自定义值';
      scCustom.style.marginTop = '8px';
      scCustom.style.display = state.values[f.key + '_kind'] === 'other' ? '' : 'none';
      scCustom.value = state.values[f.key + '_custom'] || '';
      scBox.appendChild(scCustom);
      return scBox;
    }
    if (f.type === 'radio') {
      var row = el('div', 'radio-row');
      row.dataset.key = f.key;
      resolveOptions(f).forEach(function (o) {
        var lab = document.createElement('label');
        if (o.disabled) lab.className = 'disabled';
        var inp = document.createElement('input');
        inp.type = 'radio';
        inp.name = f.key;
        inp.value = o.value;
        inp.checked = String(v) === String(o.value);
        inp.disabled = !!o.disabled;
        lab.appendChild(inp);
        var body = el('span', 'opt-text');
        body.appendChild(el('span', null, o.label));
        if (o.desc) body.appendChild(el('small', null, o.desc));
        lab.appendChild(body);
        row.appendChild(lab);
      });
      return row;
    }
    if (f.type === 'tiers') {
      var grid = el('div', 'tiers');
      grid.dataset.key = f.key;
      return grid;
    }
    if (f.type === 'textarea') {
      var ta = document.createElement('textarea');
      ta.id = 'f_' + f.key;
      ta.dataset.key = f.key;
      ta.placeholder = f.placeholder || '';
      ta.value = v == null ? '' : String(v);
      return ta;
    }
    var wrap = el('div', f.unit ? 'with-unit' : '');
    var inp = document.createElement('input');
    inp.type = f.type === 'number' ? 'number' : 'text';
    if (f.type === 'number') { inp.min = '1'; inp.step = '1'; inp.inputMode = 'numeric'; }
    inp.id = 'f_' + f.key;
    inp.dataset.key = f.key;
    inp.placeholder = f.placeholder || '';
    inp.value = v == null ? '' : String(v);
    if (f.datalist) {
      var listId = 'dl_' + f.key;
      var dl = document.createElement('datalist');
      dl.id = listId;
      (f.datalist() || []).forEach(function (o) {
        var op = document.createElement('option');
        op.value = o;
        dl.appendChild(op);
      });
      inp.setAttribute('list', listId);
      wrap.appendChild(dl);
    }
    wrap.appendChild(inp);
    if (f.unit) wrap.appendChild(el('span', 'unit', f.unit));
    return wrap;
  }

  function resolveOptions(f) {
    var opts = f.options;
    if (f.optionsRef && SCHEMA && SCHEMA.refs) {
      opts = SCHEMA.refs[f.optionsRef] || [];
    } else if (f.optionsFrom === 'detected.products') {
      opts = DETECTED.products || [];
    }
    if (f.key === 'reuse_product') {
      return (opts || []).map(function (p) {
        if (typeof p === 'string') {
          var parts = p.split('/');
          return { value: p, label: p, desc: parts.length > 1 ? '产品厂商 ' + parts[0] : '' };
        }
        return p;
      });
    }
    return opts || [];
  }

  /** 结构化显隐条件求值：{field, equals|notEmpty} / {all:[...]} / {any:[...]} / {detected, notEmpty} */
  function condMatch(c) {
    if (!c) return true;
    if (c.all) return c.all.every(function (x) { return condMatch(x); });
    if (c.any) return c.any.some(function (x) { return condMatch(x); });
    if (c.field) {
      var v = state.values[c.field];
      if (c.equals !== undefined) return String(v) === String(c.equals);
      if (c.notEmpty) return hasValue(v);
      return Boolean(v);
    }
    if (c.detected) {
      var arr = c.detected === 'products' ? (DETECTED.products || []) : [];
      if (c.notEmpty) return arr.length > 0;
      return true;
    }
    return true;
  }

  // ── 事件 ──
  function bindEvents() {
    var form = $('intakeForm');
    form.addEventListener('input', onInput);
    form.addEventListener('change', onInput);
    form.addEventListener('submit', onSubmit);
    $('resetBtn').addEventListener('click', doReset);
    $('previewBtn').addEventListener('click', showPreview);
    $('closeModalBtn').addEventListener('click', function () { $('modalMask').classList.remove('show'); });
    $('copyJsonBtn').addEventListener('click', copyJson);
    $('downloadJsonBtn').addEventListener('click', downloadJson);
    $('modalMask').addEventListener('click', function (e) {
      if (e.target === $('modalMask')) $('modalMask').classList.remove('show');
    });
  }

  function onInput(e) {
    var t = e.target;
    if (!t) return;
    // 交叉工具链：架构分类下拉 + “其他”手动输入
    if (t.dataset && t.dataset.key === 'toolchain_kind') {
      var kind = (t.tagName === 'SELECT' && t.options && t.options[t.selectedIndex]) ? t.options[t.selectedIndex].value : '';
      state.values.toolchain_kind = kind;
      var kindDef = null;
      TOOLCHAIN_KINDS.forEach(function (k) { if (k.value === kind) kindDef = k; });
      if (kind === 'other') {
        state.values.toolchain = state.values.toolchain_custom || '';
      } else {
        state.values.toolchain = kindDef ? kindDef.toolchain : '';
      }
      state.touched.toolchain = true;
      delete state.isDefault.toolchain;
      state.sources.toolchain = 'user_input';
      refresh();
      return;
    }
    if (t.dataset && t.dataset.key === 'toolchain_custom') {
      state.values.toolchain_custom = t.value;
      if (state.values.toolchain_kind === 'other') state.values.toolchain = t.value;
      state.touched.toolchain = true;
      delete state.isDefault.toolchain;
      state.sources.toolchain = 'user_input';
      refresh();
      return;
    }
    // 下拉 + “其他” 通用控件（烧录方式、日志来源）
    if (t.dataset && /_(kind|custom)$/.test(t.dataset.key)) {
      var scKey = t.dataset.key.replace(/_(kind|custom)$/, '');
      var scField = null;
      GROUPS.forEach(function (g) {
        g.fields.forEach(function (f) { if (f.key === scKey && f.type === 'select-custom') scField = f; });
      });
      if (scField) {
        if (/_kind$/.test(t.dataset.key)) {
          var scKind = (t.tagName === 'SELECT' && t.options && t.options[t.selectedIndex]) ? t.options[t.selectedIndex].value : '';
          state.values[scKey + '_kind'] = scKind;
          state.values[scKey] = scKind === 'other' ? (state.values[scKey + '_custom'] || '') : scKind;
        } else {
          state.values[scKey + '_custom'] = t.value;
          if (state.values[scKey + '_kind'] === 'other') state.values[scKey] = t.value;
        }
        state.touched[scKey] = true;
        delete state.isDefault[scKey];
        state.sources[scKey] = 'user_input';
        refresh();
        return;
      }
    }
    var key = t.dataset ? t.dataset.key : null;
    if (!key) {
      if (t.name && GROUPS.some(function (g) { return g.fields.some(function (f) { return f.key === t.name; }); })) {
        key = t.name;
      }
    }
    if (!key) return;
    state.touched[key] = true;
    delete state.isDefault[key];
    if (t.tagName === 'SELECT') {
      var selOpt = t.options && t.options[t.selectedIndex];
      state.values[key] = selOpt ? selOpt.value : '';
    } else if (t.type === 'radio') {
      state.values[key] = t.value;
    } else {
      state.values[key] = t.value;
    }
    state.sources[key] = 'user_input';
    // 仅 XTS 任务默认复用已有工程（用户手动改过适配方式则尊重）
    if (key === 'task_type' && !state.touched.adapt_mode) {
      state.values.adapt_mode = state.values.task_type === 'xts' ? 'reuse' : 'fresh';
    }
    // 产品名变化时，板级名在用户未手动改过的情况下跟随
    if (key === 'product_name' && !state.touched.board_name) {
      state.values.board_name = t.value;
    }
    if (key === 'ram_size') {
      var ram = Number(t.value);
      var allowed = allowedTiers();
      if (!allowed.length) {
        state.values.solution_tier = '';
        delete state.isDefault.solution_tier;
      } else if (allowed.indexOf(state.values.solution_tier) < 0) {
        // 用户没主动选过档位时，跟随 RAM 取最高可用档
        state.values.solution_tier = state.touched.solution_tier ? '' : defaultTierFor(ram);
        if (state.values.solution_tier) state.isDefault.solution_tier = true;
        else delete state.isDefault.solution_tier;
      }
    }
    refresh();
  }

  function refresh() {
    GROUPS.forEach(function (g) {
      g.fields.forEach(function (f) {
        var wrap = document.querySelector('.field[data-key="' + f.key + '"]');
        if (!wrap) return;
        var visible = condMatch(f.visibleWhen);
        wrap.classList.toggle('hidden', !visible);

        var req = isRequired(f);
        var badge = wrap.querySelector('[data-role="badge"]');
        if (badge) {
          badge.className = 'badge ' + (req === 'req' ? 'req' : 'opt');
          txt(badge, req === 'req' ? '必填' : '可选');
        }
        var src = state.sources[f.key];
        var srcBadge = wrap.querySelector('[data-role="srcbadge"]');
        if (srcBadge) {
          if (visible && src && src !== 'user_input') {
            srcBadge.style.display = '';
            txt(srcBadge, '已预填');
            srcBadge.title = '来源：' + srcLabel(src);
          } else {
            srcBadge.style.display = 'none';
          }
        }
        syncControl(f, wrap, visible);
      });
    });
    updateTierGrid();
    updateProgress();
  }

  function isRequired(f) {
    if (f.required === true) return 'req';
    if (f.required === false) return 'opt';
    return 'opt';
  }

  function syncControl(f, wrap, visible) {
    if (!visible) return;
    var v = state.values[f.key];
    if (f.type === 'radio') {
      wrap.querySelectorAll('.radio-row label').forEach(function (lab) {
        var inp = lab.querySelector('input');
        var on = inp && String(inp.value) === String(v);
        inp.checked = on;
        lab.classList.toggle('checked', on);
      });
      return;
    }
    if (f.type === 'select') {
      var sel = wrap.querySelector('select');
      if (sel) setSelectValue(sel, v);
      return;
    }
    if (f.type === 'toolchain') {
      var tsel = wrap.querySelector('select[data-key="toolchain_kind"]');
      if (tsel) setSelectValue(tsel, state.values.toolchain_kind || '');
      var custom = wrap.querySelector('input[data-key="toolchain_custom"]');
      if (custom) {
        var isOther = state.values.toolchain_kind === 'other';
        custom.style.display = isOther ? '' : 'none';
        if (document.activeElement !== custom) custom.value = state.values.toolchain_custom || '';
      }
      return;
    }
    if (f.type === 'tiers') return;
    if (f.type === 'static') return;
    if (f.type === 'select-custom') {
      var scSel = wrap.querySelector('select[data-key="' + f.key + '_kind"]');
      if (scSel) setSelectValue(scSel, state.values[f.key + '_kind'] || '');
      var scCustom = wrap.querySelector('input[data-key="' + f.key + '_custom"]');
      if (scCustom) {
        var scOther = state.values[f.key + '_kind'] === 'other';
        scCustom.style.display = scOther ? '' : 'none';
        if (document.activeElement !== scCustom) scCustom.value = state.values[f.key + '_custom'] || '';
      }
      return;
    }
    var ctrl = wrap.querySelector('input[data-key], textarea[data-key]');
    if (ctrl && ctrl.value !== String(v == null ? '' : v) && document.activeElement !== ctrl) {
      ctrl.value = v == null ? '' : String(v);
    }
  }

  function updateTierGrid() {
    var f = null;
    GROUPS.forEach(function (g) { g.fields.forEach(function (x) { if (x.type === 'tiers') f = x; }); });
    if (!f) return;
    var wrap = document.querySelector('.field[data-key="' + f.key + '"]');
    if (!wrap) return;
    var grid = wrap.querySelector('.tiers');
    if (!grid) return;
    var ram = Number(state.values.ram_size);
    var hasRam = ram > 0;
    var allowed = allowedTiers();
    // 提示条放在方案卡片上方：先看筛选说明/选中后的说明，再看卡片
    var banner = wrap.querySelector('.banner');
    if (!banner) banner = el('div', 'banner');
    wrap.insertBefore(banner, grid);
    grid.innerHTML = '';
    TIERS.forEach(function (t) {
      var on = !t.disabled && (!hasRam || t.kb <= ram);
      var checked = state.values.solution_tier === t.value;
      var lab = el('label', 'tier' + (checked ? ' checked' : '') + (on ? '' : ' disabled'));
      var top = el('div', 'tier-top');
      var inp = document.createElement('input');
      inp.type = 'radio';
      inp.name = 'solution_tier';
      inp.value = t.value;
      inp.checked = checked;
      inp.disabled = !on;
      inp.dataset.key = 'solution_tier';
      top.appendChild(inp);
      top.appendChild(el('strong', null, t.label));
      var flagText = t.disabled ? '暂未支持' : (checked ? '已选择' : (hasRam ? '可用' : '待填 RAM'));
      var flag = el('span', 'tier-flag', flagText);
      top.appendChild(flag);
      lab.appendChild(top);
      var pro = el('div', 'tier-pro');
      pro.appendChild(el('b', null, '描述'));
      pro.appendChild(document.createTextNode(' ' + t.pros));
      lab.appendChild(pro);
      lab.addEventListener('click', function (ev) {
        if (!on) { ev.preventDefault(); return; }
      });
      grid.appendChild(lab);
    });

    var selKb = tierKb(state.values.solution_tier);
    if (!hasRam) {
      txt(banner, '填写 RAM 大小后自动筛选可用方案。');
      banner.classList.add('show');
    } else if (allowed.length === 0) {
      txt(banner, ram < 32
        ? 'RAM 小于 32K：当前没有可用的适配方案，请先确认芯片 RAM 是否填写正确。'
        : '当前 RAM 没有可用适配方案。');
      banner.classList.add('show');
    } else if (!state.values.solution_tier) {
      txt(banner, '请选择适配方案（当前可用：' + allowed.map(function (v) { return v.toUpperCase(); }).join(' / ') + '）。');
      banner.classList.add('show');
    } else {
      banner.classList.remove('show');
    }
  }

  function updateProgress() {
    var total = 0, filled = 0, defaultFilled = 0;
    GROUPS.forEach(function (g) {
      g.fields.forEach(function (f) {
        var visible = condMatch(f.visibleWhen);
        if (!visible) return;
        if (isRequired(f) === 'opt') return;
        total++;
        if (hasValue(state.values[f.key])) {
          filled++;
          if (state.isDefault[f.key]) defaultFilled++;
        }
      });
    });
    var bar = $('progressBar');
    bar.innerHTML = '';
    for (var i = 0; i < total; i++) {
      bar.appendChild(el('span', 'seg' + (i < filled ? ' on' : '')));
    }
    var complete = total > 0 && filled >= total;
    $('progressWrap').classList.toggle('complete', complete);
    $('progressText').textContent = total > 0
      ? filled + '/' + total
        + (defaultFilled > 0 ? ' · 含默认值 ' + defaultFilled + ' 项' : '')
        + (complete ? ' · 可提交' : '')
      : '无必填项';
    $('progressText').title = defaultFilled > 0
      ? '其中 ' + defaultFilled + ' 项使用默认值，尚未手动修改'
      : '';
  }

  function hasValue(v) {
    return v !== undefined && v !== null && String(v).trim() !== '';
  }

  /** select 赋值：按 option 匹配 selectedIndex（比直接赋 .value 兼容性更好） */
  function setSelectValue(sel, value) {
    var v = value == null ? '' : String(value);
    var idx = 0;
    for (var i = 0; i < sel.options.length; i++) {
      if (String(sel.options[i].value) === v) { idx = i; break; }
    }
    sel.selectedIndex = idx;
    if (sel.classList) {
      var chosen = sel.options && sel.options[idx] ? String(sel.options[idx].value) : '';
      sel.classList.toggle('is-placeholder', chosen === '');
    }
  }

  // ── 校验 ──
  function collectAnswers() {
    var out = {};
    GROUPS.forEach(function (g) {
      g.fields.forEach(function (f) {
        var visible = condMatch(f.visibleWhen);
        if (!visible) return;
        var v = state.values[f.key];
        if (v === undefined || v === null || String(v).trim() === '') return;
        out[f.key] = String(v).trim();
      });
    });
    // reuse 选中：用已有产品覆盖产品身份
    if (out.adapt_mode === 'reuse' && out.reuse_product) {
      var p = String(out.reuse_product).split('/');
      if (p.length >= 2) {
        out.prod_vendor = p[0];
        out.product_name = p[1];
      }
    }
    delete out.reuse_product;
    // JLink 器件名仅在 jlink 时保留
    if (out.flash_method !== 'jlink') delete out.jlink_device;
    return out;
  }

  function validate() {
    var errors = [];
    GROUPS.forEach(function (g) {
      g.fields.forEach(function (f) {
        var wrap = document.querySelector('.field[data-key="' + f.key + '"]');
        if (!wrap || wrap.classList.contains('hidden')) return;
        wrap.classList.remove('invalid');
        var errEl = wrap.querySelector('[data-role="err"]');
        if (errEl) txt(errEl, '');
        var v = state.values[f.key];
        var req = isRequired(f);
        if (req !== 'opt' && !hasValue(v)) {
          errors.push({ key: f.key, msg: f.label + ' 为必填项' });
          return;
        }
        if ((f.key === 'ram_size' || f.key === 'flash_size') && hasValue(v)) {
          var n = Number(v);
          if (!isFinite(n) || n <= 0 || Math.floor(n) !== n) errors.push({ key: f.key, msg: f.label + ' 必须是正整数（数字 KB，不带单位）' });
        }
        if (f.key === 'chip' && hasValue(v) && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(String(v).trim())) {
          errors.push({ key: f.key, msg: '芯片型号必须是 ASCII 安全标识（字母/数字开头，可含 _ . -，≤64 字符）' });
        }
        if (f.key === 'solution_tier' && hasValue(v)) {
          var tier = null;
          TIERS.forEach(function (t) { if (t.value === String(v)) tier = t; });
          if (!tier || tier.disabled) {
            errors.push({ key: f.key, msg: '该适配方案暂未支持' });
          } else if (allowedTiers().indexOf(String(v)) < 0) {
            errors.push({ key: f.key, msg: '所选方案必须 ≤ 芯片物理 RAM' });
          }
        }
      });
    });
    if (hasValue(state.values.ram_size) && Number(state.values.ram_size) < 32) {
      errors.push({ key: 'ram_size', msg: 'RAM < 32K，当前没有可用适配方案' });
    }
    errors.forEach(function (e) {
      var wrap = document.querySelector('.field[data-key="' + e.key + '"]');
      if (!wrap) return;
      wrap.classList.add('invalid');
      var errEl = wrap.querySelector('[data-role="err"]');
      if (errEl) txt(errEl, e.msg);
    });
    return errors;
  }

  function payload() {
    var answers = collectAnswers();
    var sources = {};
    Object.keys(answers).forEach(function (k) {
      sources[k] = state.touched[k] || !state.sources[k] ? 'user_input' : state.sources[k];
    });
    return { answers: answers, sources: sources, submitted_at: new Date().toISOString() };
  }

  function onSubmit(e) {
    e.preventDefault();
    if (state.submitted) return;
    var errs = validate();
    if (!CFG.submitUrl && errs.length === 0) {
      // 离线模式（直接双击打开 HTML 文件）：无服务端，退化为生成可复制的 JSON
      showPreview();
      $('actionNote').textContent = '离线模式：请复制/下载 JSON 交给 Agent';
      return;
    }
    var box = $('submitError');
    if (errs.length) {
      box.textContent = '还有 ' + errs.length + ' 项需要修正：\n' +
        errs.map(function (e) { return '· ' + e.msg; }).join('\n');
      box.classList.add('show');
      var first = document.querySelector('.field.invalid');
      if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    box.classList.remove('show');
    var btn = $('submitBtn');
    btn.disabled = true;
    btn.textContent = '提交中…';
    var data = payload();
    fetch(CFG.submitUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok || body.ok === false) {
          throw new Error((body && body.errors && body.errors.join('；')) || ('HTTP ' + res.status));
        }
        return body;
      });
    }).then(function () {
      state.submitted = true;
      $('intakeForm').style.display = 'none';
      $('donePanel').classList.add('show');
      var lines = ['已提交内容：'];
      Object.keys(data.answers).forEach(function (k) {
        lines.push('  ' + k + ': ' + data.answers[k]);
      });
      lines.push('');
      lines.push('来源：' + Object.keys(data.sources).map(function (k) {
        return k + '=' + data.sources[k];
      }).join(' · '));
      $('doneSummary').textContent = lines.join('\n');
      $('actionNote').textContent = '已提交';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function (err) {
      btn.disabled = false;
      btn.textContent = '提交并返回给 Agent';
      box.textContent = '提交失败：' + (err && err.message ? err.message : String(err)) +
        '\n请确认终端里的 intake_form 仍在运行、URL 未被关闭；也可点「预览 JSON」复制结果后手动回复 Agent。';
      box.classList.add('show');
    });
  }

  function doReset() {
    state.values = {};
    state.sources = {};
    state.touched = {};
    state.isDefault = {};
    initValues();
    // 重建控件值
    GROUPS.forEach(function (g) {
      g.fields.forEach(function (f) {
        var wrap = document.querySelector('.field[data-key="' + f.key + '"]');
        if (!wrap) return;
        wrap.classList.remove('invalid');
        var errEl = wrap.querySelector('[data-role="err"]');
        if (errEl) txt(errEl, '');
      });
    });
    refresh();
    $('submitError').classList.remove('show');
  }

  function showPreview() {
    $('jsonPreview').value = JSON.stringify(payload(), null, 2);
    $('modalMask').classList.add('show');
  }

  function copyJson() {
    var ta = $('jsonPreview');
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    var btn = $('copyJsonBtn');
    btn.textContent = '已复制';
    setTimeout(function () { btn.textContent = '复制'; }, 1500);
  }

  function downloadJson() {
    var blob = new Blob([$('jsonPreview').value], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'task-intake-' + (state.values.chip || 'answers') + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  // ── 倒计时（在线模式才有 expiresAt；离线预览不显示） ──
  function startCountdown() {
    var el = $('countdown');
    if (!el || !EXPIRES_AT) return;
    el.style.display = '';
    var timer = null;
    function stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }
    function tick() {
      if (state.submitted) {
        el.textContent = '已提交';
        el.classList.remove('warn');
        stop();
        return;
      }
      var left = EXPIRES_AT - Date.now();
      if (left <= 0) {
        el.textContent = '已过期';
        el.classList.remove('warn');
        el.classList.add('expired');
        var btn = $('submitBtn');
        if (btn) {
          btn.disabled = true;
          btn.textContent = '已过期';
        }
        stop();
        return;
      }
      var sec = Math.ceil(left / 1000);
      var m = Math.floor(sec / 60);
      var s = sec % 60;
      el.textContent = m + ':' + (s < 10 ? '0' + s : s);
      el.classList.toggle('warn', sec <= 120);
    }
    tick();
    if (!state.submitted && Date.now() < EXPIRES_AT) {
      timer = setInterval(tick, 1000);
    }
  }

  // ── 启动：schema 优先取工具注入；静态 HTTP 预览则加载同目录 schema ──
  function boot(schema) {
    if (!schema || !Array.isArray(schema.groups)) {
      failSchema(new Error('schema 缺少 groups'));
      return;
    }
    SCHEMA = schema;
    var refs = schema.refs || {};
    TIERS = refs.tiers || [];
    TASK_TYPES = refs.taskTypes || [];
    TOOLCHAIN_KINDS = refs.toolchainKinds || [];
    FLASH_METHODS = refs.flashMethods || [];
    LOG_SOURCES = refs.logSources || [];
    GROUPS = schema.groups;

    initValues();
    render();
    startCountdown();

    if (!CFG.submitUrl) {
      $('submitBtn').textContent = '生成 JSON（离线）';
      $('actionNote').textContent = '离线模式：填写后生成 JSON，复制/下载交给 Agent';
    }
  }

  function failSchema(err) {
    var host = $('groups');
    if (host) {
      var box = el('div', 'submit-error show');
      box.textContent = '问卷 schema 加载失败：' + (err && err.message ? err.message : String(err))
        + '\n请通过 HTTP 打开页面（静态预览或 intake_form），或使用导出的 standalone.html。';
      host.appendChild(box);
    }
    var btn = $('submitBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '不可用';
    }
  }

  if (CFG.schema) {
    boot(CFG.schema);
  } else {
    fetch('intake-form.schema.json', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(boot)
      .catch(failSchema);
  }

  // 动态新增的条件字段（select 选项）随状态刷新
  window.addEventListener('resize', function () { /* no-op, layout only */ });
})();
