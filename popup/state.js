import { DEFAULT_SETTINGS, LIMITS, MODES, VIEWS } from '../shared/constants.js';

export function clampPage(page, totalPages) {
  const requested = Number.isInteger(page) && page > 0 ? page : 1;
  if (!Number.isInteger(totalPages) || totalPages <= 0) return 1;
  return Math.min(requested, totalPages);
}

export function paginate(items, page = 1, pageSize = 50) {
  const list = Array.isArray(items) ? items : [];
  const totalPages = list.length === 0 ? 0 : Math.ceil(list.length / pageSize);
  const currentPage = clampPage(page, totalPages);
  const start = totalPages === 0 ? 0 : (currentPage - 1) * pageSize;
  return {
    items: totalPages === 0 ? [] : list.slice(start, start + pageSize),
    page: currentPage,
    totalPages,
    pageLabel: totalPages === 0 ? '0/0' : `${currentPage}/${totalPages}`,
    canPrev: totalPages > 0 && currentPage > 1,
    canNext: totalPages > 0 && currentPage < totalPages,
  };
}

export function footerText({ mode, view, query = '', total = 0, matchCount = 0, loaded = 0, limit = DEFAULT_SETTINGS.normal.maxRecords }) {
  const hasQuery = typeof query === 'string' && query.trim() !== '';
  if (view === VIEWS.recent) {
    return hasQuery ? `匹配 ${matchCount} 条` : `共 ${total} 条 · 上限 ${limit}`;
  }
  if (mode === MODES.normal) {
    return hasQuery
      ? `匹配 ${loaded} 条 · 展示上限 ${limit}`
      : `已载入 ${loaded} 条 · 展示上限 ${limit}`;
  }
  return hasQuery ? `匹配 ${matchCount} 条` : `共 ${total} 条 · 上限 ${limit}`;
}

export function emptyText({ mode, view, query = '', sessionActive = true, loading = false }) {
  if (loading) return '正在加载…';
  const hasQuery = typeof query === 'string' && query.trim() !== '';
  if (view === VIEWS.recent) return hasQuery ? '没有匹配的记录' : '暂无最近关闭记录';
  if (mode === MODES.normal) {
    return hasQuery ? 'Chrome 历史中没有匹配的记录' : 'Chrome 历史中暂无可展示的记录';
  }
  if (!sessionActive) return '本次无痕会话已结束，记录已清空';
  return hasQuery ? '没有匹配的记录' : '本次无痕会话暂无访问记录';
}

export function canDelete(mode, view) {
  return !(mode === MODES.normal && view === VIEWS.history);
}

export function canClear(mode, view) {
  return !(mode === MODES.normal && view === VIEWS.history);
}

export function clearScopeText(mode, view) {
  if (view === VIEWS.recent) {
    return mode === MODES.incognito ? '清空本次无痕最近关闭' : '清空普通最近关闭';
  }
  return '清空本次无痕访问历史';
}

export function clearConfirmText(mode, view) {
  if (view === VIEWS.recent) {
    return mode === MODES.incognito
      ? '确认清空本次无痕会话的最近关闭记录？访问历史不受影响。'
      : '确认清空全部普通最近关闭记录？不会影响 Chrome 历史。';
  }
  return '确认清空本次无痕会话的访问历史？最近关闭不受影响。';
}

export function trimConfirmText({ mode, view = VIEWS.recent, recent = 0, history = 0, limit = DEFAULT_SETTINGS.normal.maxRecords }) {
  if (mode === MODES.incognito) {
    const isHistory = view === VIEWS.history;
    const label = isHistory ? '历史记录' : '最近关闭记录';
    const other = isHistory ? '最近关闭' : '历史记录';
    const count = isHistory ? history : recent;
    return `保存后将删除最旧的 ${count} 条${label}，保留最新 ${limit} 条；${other}不受影响。此操作不可撤销。`;
  }
  return `保存后将删除最旧的 ${recent} 条最近关闭记录，保留最新 ${limit} 条。此操作不可撤销。`;
}

export function maxScopeText(mode) {
  return mode === MODES.incognito
    ? '无痕窗口：两个列表分别设置。'
    : '普通窗口：两个列表分别设置。';
}

export function maxLabel(mode) {
  return '最近关闭保留条数';
}

export function dataNote(mode) {
  return mode === MODES.incognito
    ? '无痕记录临时保存，不上传。'
    : '记录保存在本机，不上传。';
}

/** 常驻说明保持简短，完整规则由问号弹窗按当前模式提供。 */
export function settingsHelp(topic, mode, view = VIEWS.recent) {
  const incognito = mode === MODES.incognito;
  const { min, max } = LIMITS.maxRecords;
  const range = `可设置 ${min}–${max} 条，默认 ${DEFAULT_SETTINGS.normal.maxRecords} 条。小于 ${min} 按 ${min} 保存，大于 ${max} 按 ${max} 保存；空值和小数不能保存。`;
  const topics = {
    shortcut: {
      title: '恢复快捷键',
      sections: [
        ['如何录入', '点击输入框，按下两键或三键，如 Alt+Z、Ctrl+Alt+Z。按键会实时显示，松手后点击保存；按 Esc 取消。支持 1–2 个 Ctrl/Alt/Shift/Meta 修饰键，加一个字母、数字、F1–F12 或导航键。'],
        ['恢复规则', '每次恢复当前窗口模式最新关闭的一条标签，成功后删除这条关闭记录，失败则保留。普通与无痕共用快捷键，各自恢复自己的记录。'],
        ['在哪里生效', '可在已授权的 HTTP/HTTPS 网页（含 iframe）和插件列表中使用，输入框与编辑区不触发。地址栏、新标签页、chrome:// 页面和 Chrome 应用商店不支持；浏览器或系统保留的按键可能优先。'],
        ['无法恢复时', '插件会自动为已打开的可用网页补上快捷键监听。仍无法恢复时，可开启下方调试日志，在网页空白处试按后查看页面状态和处理结果。'],
      ],
    },
    limits: {
      title: '条数上限',
      sections: [
        ['可设置的范围', range],
        ['两个列表独立', incognito
          ? '最近关闭与历史记录分别保留本次无痕会话的内容，修改其中一项不会裁剪另一列表，也不影响普通记录。'
          : '最近关闭限制本机保留的关闭记录；历史记录只限制从 Chrome 载入的展示条数。两项分别设置，展示上限不会删除 Chrome 历史。'],
        ['下调上限', '超出新上限的最旧自有记录会被删除，保存前会显示删除条数并请你确认。提高上限无法找回已删除的记录。'],
      ],
    },
    width: {
      title: '弹窗宽度',
      sections: [
        ['调整范围', `默认 ${DEFAULT_SETTINGS.popupWidth}px，可设置 ${LIMITS.popupWidth.min}–${LIMITS.popupWidth.max}px。超出范围会按最近的边界值保存，并提示实际保存值。`],
        ['生效范围', '普通与无痕窗口共用宽度，保存后立即生效。调整宽度不会删除记录，也不会重置当前视图和搜索词。'],
      ],
    },
    incognito: {
      title: '本次无痕记录',
      sections: [
        ['自动清空', '多个无痕窗口共用本次记录。关闭最后一个无痕窗口后全部清空，再打开就是新的一次会话。最小化、切换窗口或关闭插件弹窗不会清空。'],
        ['手动清空', '“清空本次记录”会删除无痕最近关闭和访问历史，普通记录不受影响。你保存的快捷键、条数和宽度设置会保留。'],
        ['存储空间', '显示的占用为本次无痕记录的估算值。记录或网址过长导致空间不足时，可下调条数上限或清空本次记录；浏览器重启或重新加载扩展也会清空本次记录。'],
      ],
    },
    clear: {
      title: '清空当前列表',
      sections: [
        ['本次会清空', clearScopeText(mode, view)],
        ['其他记录', incognito
          ? '仅清空当前无痕列表，另一无痕列表和普通记录不受影响。'
          : '仅删除扩展保存的普通最近关闭记录，不会影响 Chrome 历史或无痕记录。'],
        ['删除后', '此操作不可撤销，执行前会再次确认。随后真实关闭或访问的页面仍会正常记录。'],
      ],
    },
    history: {
      title: 'Chrome 历史',
      sections: [
        ['历史来源', '普通历史由 Chrome 管理，插件只读查询并展示，不复制或删除浏览器历史。展示上限只影响插件列表。'],
        ['管理历史', '点击“在 Chrome 中管理历史”可查看或删除浏览器历史；在 Chrome 中执行的删除操作会影响浏览器自身的数据。'],
      ],
    },
    debug: {
      title: '调试日志',
      sections: [
        ['如何使用', '默认关闭。开启后，回到网页空白处试按快捷键，再打开“查看日志”。可复制日志用于排查，或清空当前模式的日志；关闭开关后停止新增。'],
        ['记录内容', '仅记录监听是否就绪、已配置组合是否匹配、是否因编辑区忽略和恢复结果；不记录网址、标题、输入内容或其他按键。日志只临时保存在本机，最多保留 200 条，浏览器重启后清空。'],
        ['普通与无痕', '两种模式分别查看和清空日志。无痕日志仅属于本次会话，关闭最后一个无痕窗口后自动清空，不会进入普通模式日志。'],
      ],
    },
    privacy: {
      title: '数据与隐私',
      sections: [
        ['普通与无痕', incognito
          ? '无痕网址与标题仅临时保存，关闭最后一个无痕窗口后自动清空，不写入 Chrome 历史。普通与无痕互不展示记录。'
          : '普通最近关闭持久保存在本机，普通历史由 Chrome 管理，插件只读查询。普通与无痕互不展示记录。'],
        ['本地处理', '记录不上传、不同步，无需账号。网页快捷键只匹配按键组合，不读取输入框内容，也不保存或上传按键。'],
      ],
    },
  };
  return topics[topic] || null;
}

export function shortcutDiagnosticsHelp(data) {
  const pageMessages = {
    ready: data.page?.focus === 'editable'
      ? '监听已就绪，但焦点在输入框或编辑区，本插件不会在这里恢复标签。请点击网页空白处再按键。'
      : data.page?.focus === 'frame'
        ? '主页面监听已就绪，焦点位于嵌入页面。请回到网页空白处试按，以排除焦点影响。'
        : '当前主页面监听已就绪。关闭插件设置后，可在网页空白处按键恢复。',
    missing: '未检测到可用监听。请检查扩展的网站访问权限，切换到此网页后重试；仍无效可刷新网页。',
    'stale-binding': '页面仍在使用旧设置，请切换到此网页以重新加载监听，仍无效可刷新网页。',
    loading: '页面监听正在初始化，请待网页加载完成后再检查。',
    failed: '页面快捷键监听初始化失败，请刷新网页；如果仍失败，请重新加载扩展。',
    restricted: '此页面受浏览器限制，不能监听快捷键。请切换到已授权的 HTTP/HTTPS 网页，或在插件列表中使用。',
    popup: '当前在插件页面中，设置页不会执行恢复。请返回插件列表，或回到网页空白处使用快捷键。',
    'no-tab': '当前窗口没有可检查的活动标签页。',
    unavailable: '暂时无法确认当前页面，请回到目标窗口后重新检查。',
    disabled: '恢复快捷键已停用，请录入组合并保存后再检查。',
  };
  const lastMessages = {
    'entry-not-found': '按键已收到，但本模式没有最近关闭记录。请先关闭一个网页再试。',
    'session-ended': '按键已收到，但对应的无痕会话已结束，旧记录不能恢复。',
    'incognito-denied': '按键已收到，但未获得无痕运行权限，请在扩展详情页检查授权。',
    'context-lost': '按键来源已关闭或更换了文档，请回到当前网页重新尝试。',
    'window-unavailable': '按键已收到，但目标窗口或权限状态暂不可用，请稍后重试。',
    'storage-error': '按键已收到，但记录清理失败，标签可能已经打开。请检查浏览器存储空间。',
    'invalid-shortcut': '页面与后台使用的快捷键不一致，请刷新网页后重试。',
  };
  const sections = [];
  sections.push(['当前快捷键', data.shortcut || '已停用']);
  sections.push(['当前页面', pageMessages[data.page?.state] || pageMessages.unavailable]);
  const mode = data.mode === MODES.incognito ? '无痕' : '普通';
  sections.push(['可恢复记录', `${mode}模式当前有 ${data.recentCount} 条最近关闭记录。查看日志不会恢复或删除这些记录。`]);
  if (data.last) {
    const time = new Date(data.last.at).toLocaleTimeString('zh-CN', { hour12: false });
    sections.push([`上次收到按键（${time}）`, data.last.ok
      ? '已成功恢复一条标签，并删除对应关闭记录。'
      : lastMessages[data.last.code] || '按键已收到，但恢复没有完成，请在可用窗口中重试。']);
  } else {
    sections.push(['按键是否到达', '尚未收到当前组合的有效恢复信号。请回到网页空白处试按，再重新打开日志查看。']);
  }
  return { title: '调试日志', sections };
}

export function formatMegabytes(bytes) {
  const mb = (Number.isFinite(bytes) ? bytes : 0) / (1024 * 1024);
  if (mb > 0 && mb < 0.1) return '<0.1';
  return mb >= 10 ? mb.toFixed(0) : mb.toFixed(1);
}

export function quotaWarningText({ projectedBytes, quotaBytes }) {
  return `按当前记录的平均大小估算，两个列表都存满时约占 ${formatMegabytes(projectedBytes)} MB，接近或超过浏览器为无痕临时数据提供的 ${formatMegabytes(quotaBytes)} MB 空间；超出后新记录只能暂存在内存中，扩展休眠后可能丢失。`;
}

export function storageUsageText({ bytesInUse, quotaBytes }) {
  return `已用 ${formatMegabytes(bytesInUse)} MB / ${formatMegabytes(quotaBytes)} MB`;
}
