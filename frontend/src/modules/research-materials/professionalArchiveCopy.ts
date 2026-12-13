import type { AppLocale } from '../../i18n/appLocale'
import type {
  ConsentScope,
  DeidentificationStatus,
  MaterialKind,
  MaterialRelationType,
  ModelProcessingScope,
  ResearchRole,
  ResearchStage,
  SensitivityLevel,
} from './professionalMaterialsModel'

// The transport retains the existing default message for non-UI consumers.
// Only failures identified by this key may be translated; service detail is data.
export const archiveFailureDefaults = {
  load: '研究档案暂时无法加载。',
  profile: '材料档案暂时无法保存。',
  batch: '批次暂时无法创建。',
  collection: '集合暂时无法创建。',
  researchCase: '个案暂时无法创建。',
  relation: '材料关系暂时无法创建。',
  entry: '文献条目暂时无法创建。',
  upload: '批量上传暂时无法完成。',
  import: '文献条目暂时无法导入。',
  doi: 'DOI 元数据暂时无法获取。',
  export: '文献条目暂时无法导出。',
}

export type ArchiveFailureKey = keyof typeof archiveFailureDefaults
type PolicyChoice = ResearchRole | ResearchStage | SensitivityLevel | ConsentScope | DeidentificationStatus | ModelProcessingScope

const zh = {
  loading: '正在清点研究档案',
  unavailable: '当前材料档案暂时无法打开。',
  operationFailed: '操作暂时无法完成。',
  failures: archiveFailureDefaults,
  inventory: {
    heading: '档案清点',
    catalog: '待编目',
    pending: '待去标识化',
    restricted: '限制模型处理',
    duplicates: '疑似重复文献',
    canRead: '当前材料仍可人工阅读。',
    cannotRead: '当前材料不允许人工阅读。',
    deidentificationPending: '去标识化尚未完成。',
    externalRestricted: '外部模型处理受限。',
  },
  profile: {
    current: '当前材料',
    heading: '身份、伦理与处理范围',
    role: '研究角色',
    type: '专业类型',
    typeHint: '如：半结构访谈',
    stage: '研究阶段',
    sensitivity: '敏感性',
    consent: '同意范围',
    deidentification: '去标识化',
    processing: '模型处理',
    batch: '批次',
    unassigned: '未归批次',
    tags: '标签',
    separator: '用逗号分隔',
    tagsHint: '迁移，照护',
    collections: '材料集合',
    saving: '正在保存',
    save: '保存材料档案',
  },
  choices: {
    empirical_material: '经验材料', literature: '文献', research_process: '研究过程',
    prior_draft: '既有草稿', dataset: '数据集', result: '研究结果', other: '其他',
    intake: '待清点', collection: '采集中', analysis: '分析中', writing: '写作中', archived: '已归档',
    public: '公开', internal: '内部', sensitive: '敏感', highly_sensitive: '高度敏感',
    public_use: '可公开使用', project_only: '仅本研究', team_only: '仅研究团队',
    manual_review_only: '仅人工阅读', withdrawn: '已撤回',
    not_required: '无需去标识化', pending: '待去标识化', partial: '部分完成', complete: '已完成',
    manual_only: '仅人工处理', local_only: '仅本地模型', external_allowed: '允许外部模型',
  } satisfies Record<PolicyChoice, string>,
  batch: {
    heading: '批次与多文件',
    help: '每份文件独立返回结果',
    name: '新批次名称',
    hint: '如：2026 春季田野',
    create: '建立批次',
    select: '选择批次',
    kind: '批量材料类型',
    kinds: {
      paper: '论文', interview_transcript: '访谈转录', observation_record: '观察记录', field_note: '田野笔记', other: '其他',
    } satisfies Record<MaterialKind, string>,
    uploading: '正在上传',
    files: '选择多份文件',
    created: '已加入',
    failed: '未加入',
  },
  organize: {
    heading: '集合与个案',
    help: '组织关系，不复制原材料',
    name: '集合名称',
    description: '集合说明',
    optional: '说明（可选）',
    create: '新建集合',
    caseName: '个案名称',
    attributes: '个案属性',
    attributesHint: '属性，如：地区=杭州；阶段=两年内',
    link: '关联当前材料',
    collections: (n: number) => `${n} 个集合`,
    cases: (n: number) => `${n} 个个案`,
  },
  relation: {
    heading: '材料关系',
    help: '只记录可解释的连接',
    material: '关联材料',
    choose: '选择另一份材料',
    kind: '关系类型',
    labels: {
      derived_from: '源自', supplements: '补充', translation_of: '译自',
      version_of: '另一版本', describes: '描述', related: '相关',
    } satisfies Record<MaterialRelationType, string>,
    note: '关系说明',
    save: '记录关系',
    count: (n: number) => `${n} 条关系`,
  },
  literature: {
    heading: '文献交换',
    help: '保留条目与疑似重复项',
    doiHint: '输入 DOI 核对并加入',
    check: '核对 DOI',
    format: '文献交换格式',
    import: '导入条目',
    export: '导出',
    entries: (n: number) => `${n} 条文献`,
    review: (n: number) => `${n} 组待核对`,
    duplicate: (reasons: string[]) => `疑似重复：${reasons.join('、')}`,
  },
  notices: {
    profile: '材料档案已保存。',
    batch: '批次已建立，可以一次加入多份材料。',
    collection: '材料集合已建立。',
    researchCase: '个案已与当前材料关联。',
    relation: '材料关系已记录。',
    export: '文献条目已导出。',
    doi: 'DOI 元数据已核对并加入文献条目。',
    upload: (total: number, failed: number) => failed
      ? `${total - failed} 份已加入，${failed} 份需要处理。`
      : `${total} 份材料已加入批次。`,
    imported: (n: number) => `已导入 ${n} 条文献，疑似重复项会保留供核对。`,
  },
}

function count(n: number, singular: string, plural = `${singular}s`) {
  return `${n} ${n === 1 ? singular : plural}`
}

export type ProfessionalArchiveCopy = typeof zh

const en: ProfessionalArchiveCopy = {
  loading: 'Loading the research archive',
  unavailable: 'This material profile could not be opened.',
  operationFailed: 'This action could not be completed.',
  failures: {
    load: 'The research archive could not be loaded.',
    profile: 'The material profile could not be saved.',
    batch: 'The batch could not be created.',
    collection: 'The collection could not be created.',
    researchCase: 'The case could not be created.',
    relation: 'The relationship could not be saved.',
    entry: 'The reference could not be added.',
    upload: 'The batch upload could not be completed.',
    import: 'References could not be imported.',
    doi: 'DOI metadata could not be retrieved.',
    export: 'References could not be exported.',
  },
  inventory: {
    heading: 'Archive inventory',
    catalog: 'To catalog',
    pending: 'To de-identify',
    restricted: 'External model limits',
    duplicates: 'Possible duplicates',
    canRead: 'This material can still be read manually.',
    cannotRead: 'Manual reading is not permitted.',
    deidentificationPending: 'De-identification is pending.',
    externalRestricted: 'External model processing is restricted.',
  },
  profile: {
    current: 'Current material',
    heading: 'Identity, consent and processing',
    role: 'Research role',
    type: 'Specific type',
    typeHint: 'e.g. Semi-structured interview',
    stage: 'Research stage',
    sensitivity: 'Sensitivity',
    consent: 'Consent scope',
    deidentification: 'De-identification',
    processing: 'Model processing',
    batch: 'Batch',
    unassigned: 'No batch',
    tags: 'Tags',
    separator: 'Separate with commas',
    tagsHint: 'Migration, care',
    collections: 'Collections',
    saving: 'Saving',
    save: 'Save material profile',
  },
  choices: {
    empirical_material: 'Empirical material', literature: 'Literature', research_process: 'Research process',
    prior_draft: 'Earlier draft', dataset: 'Dataset', result: 'Research result', other: 'Other',
    intake: 'Awaiting review', collection: 'Collecting', analysis: 'Analyzing', writing: 'Writing', archived: 'Archived',
    public: 'Public', internal: 'Internal', sensitive: 'Sensitive', highly_sensitive: 'Highly sensitive',
    public_use: 'Public use', project_only: 'This project only', team_only: 'Research team only',
    manual_review_only: 'Manual reading only', withdrawn: 'Withdrawn',
    not_required: 'Not required', pending: 'Pending', partial: 'Partially complete', complete: 'Complete',
    manual_only: 'Manual only', local_only: 'Local models only', external_allowed: 'External models allowed',
  },
  batch: {
    heading: 'Batch uploads',
    help: 'Each file has its own result',
    name: 'New batch name',
    hint: 'e.g. Spring fieldwork',
    create: 'Create batch',
    select: 'Choose batch',
    kind: 'Batch material type',
    kinds: {
      paper: 'Paper', interview_transcript: 'Interview transcript', observation_record: 'Observation record',
      field_note: 'Field note', other: 'Other',
    },
    uploading: 'Uploading',
    files: 'Choose files',
    created: 'Added',
    failed: 'Not added',
  },
  organize: {
    heading: 'Collections and cases',
    help: 'Link materials without copying files',
    name: 'Collection name',
    description: 'Collection description',
    optional: 'Optional note',
    create: 'Create collection',
    caseName: 'Case name',
    attributes: 'Case attributes',
    attributesHint: 'e.g. Region=Wuhan; Stage=1',
    link: 'Link this material',
    collections: (n) => count(n, 'collection'),
    cases: (n) => count(n, 'case'),
  },
  relation: {
    heading: 'Material relationships',
    help: 'Record only links you can explain',
    material: 'Related material',
    choose: 'Choose another file',
    kind: 'Relationship type',
    labels: {
      derived_from: 'Derived from', supplements: 'Supplements', translation_of: 'Translation of',
      version_of: 'Version of', describes: 'Describes', related: 'Related to',
    },
    note: 'Relationship note',
    save: 'Save link',
    count: (n) => count(n, 'link'),
  },
  literature: {
    heading: 'Reference exchange',
    help: 'Keep references and possible duplicates for review',
    doiHint: 'Enter a DOI to verify and add',
    check: 'Check DOI',
    format: 'Reference format',
    import: 'Import references',
    export: 'Export',
    entries: (n) => count(n, 'reference'),
    review: (n) => `${count(n, 'group')} to review`,
    duplicate: (reasons) => `Possible duplicate: ${reasons.join(', ')}`,
  },
  notices: {
    profile: 'Material profile saved.',
    batch: 'Batch created. You can now add multiple files.',
    collection: 'Collection created.',
    researchCase: 'Case linked to the current material.',
    relation: 'Relationship saved.',
    export: 'References exported.',
    doi: 'DOI metadata verified and added to the references.',
    upload: (total, failed) => failed
      ? `${total - failed} added; ${failed} to review.`
      : `${count(total, 'file')} added to the batch.`,
    imported: (n) => `Imported ${count(n, 'reference')}. Possible duplicates are kept for review.`,
  },
}

const byLocale = { 'zh-CN': zh, 'en-US': en } satisfies Record<AppLocale, ProfessionalArchiveCopy>

export function getProfessionalArchiveCopy(locale: AppLocale) {
  return byLocale[locale]
}

export type ArchiveNotice = Exclude<keyof ProfessionalArchiveCopy['notices'], 'upload' | 'imported'>
  | { total: number; failed: number }
  | { imported: number }

export function formatArchiveNotice(notice: ArchiveNotice, copy: ProfessionalArchiveCopy['notices']) {
  if (typeof notice === 'string') return copy[notice]
  if ('imported' in notice) return copy.imported(notice.imported)
  return copy.upload(notice.total, notice.failed)
}
