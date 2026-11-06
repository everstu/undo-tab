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
        ['如何设置', '点击“前往 Chrome 设置”，在 Undo Tab 下修改或移除“恢复当前窗口模式最近关闭的标签”的快捷键。返回插件设置后自动显示当前绑定，也可点击刷新；未绑定时显示“未设置”。默认建议为 Alt+Shift+Z，实际以 Chrome 显示为准。'],
        ['恢复规则', '每次恢复当前窗口模式最新关闭的一条标签，成功后删除这条关闭记录，失败则保留。普通与无痕共用快捷键，各自恢复自己的记录。'],
        ['在哪里生效', '由 Chrome 直接处理，无需网页授权或刷新，可在网页、地址栏、新标签页和 Chrome 内部页使用，焦点在输入框时也会执行。Chrome 或系统保留的按键优先，支持的组合和是否成功绑定以 Chrome 设置为准。'],
        ['升级与排查', '旧版插件内录入的组合不会自动转为 Chrome 绑定，请在 Chrome 中重新设置。无法恢复时先确认已绑定、本模式存在最近关闭记录；无痕窗口还需开启“允许在无痕模式下运行”。'],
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
    privacy: {
      title: '数据与隐私',
      sections: [
        ['普通与无痕', incognito
          ? '无痕网址与标题仅临时保存，关闭最后一个无痕窗口后自动清空，不写入 Chrome 历史。普通与无痕互不展示记录。'
          : '普通最近关闭持久保存在本机，普通历史由 Chrome 管理，插件只读查询。普通与无痕互不展示记录。'],
        ['本地处理', '记录不上传、不同步，无需账号。快捷键由 Chrome 管理，插件不向网页注入按键监听，也不保存按键或调试日志。'],
      ],
    },
  };
  return topics[topic] || null;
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
