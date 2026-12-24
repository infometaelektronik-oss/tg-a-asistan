import { useEffect, useState } from 'react';
import { Highlight, themes } from 'prism-react-renderer';
import {
  Download,
  FileCode2,
  FolderPlus,
  Loader2,
  Plus,
  Save,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  CodeFileDoc,
  CodeProjectDoc,
  DeviceCapabilities,
  HFModelSummary,
  UserSettingsData,
} from '../types/tgai.ts';
import { CODING_LANGUAGE_LABELS, CODING_LANGUAGES } from '../lib/format.ts';
import { fetchBrowserRunnableModels } from '../lib/hfCatalog.ts';
import { localRuntime, type RuntimeSnapshot } from '../lib/localRuntime.ts';
import { colabClient, type ColabState } from '../lib/colabClient.ts';
import { buildEffectiveSystemPrompt, stripThinkingOutput } from '../lib/textSanitizer.ts';
import {
  getLocalCodeFiles,
  getLocalCodeProjects,
  saveLocalCodeFiles,
  saveLocalCodeProjects,
} from '../lib/localStore.ts';
import { ExecutionStatusStrip } from './ExecutionStatusStrip.tsx';
import { MarkdownRenderer } from './MarkdownRenderer.tsx';

const COLAB_OPTION_PREFIX = 'colab::';

interface Props {
  isDark: boolean;
  settings: UserSettingsData;
  capabilities: DeviceCapabilities | null;
}

const CODE_ACTIONS = [
  { id: 'generate', label: 'Kod Üret' },
  { id: 'explain', label: 'Açıkla' },
  { id: 'debug', label: 'Hata Ayıkla' },
  { id: 'fix', label: 'Düzelt' },
  { id: 'optimize', label: 'Optimize Et' },
  { id: 'convert', label: 'Dönüştür' },
] as const;

export function CodingCenterView({ isDark, settings, capabilities }: Props) {
  const [projects, setProjects] = useState<CodeProjectDoc[]>([]);
  const [activeProject, setActiveProject] = useState<CodeProjectDoc | null>(null);
  const [files, setFiles] = useState<CodeFileDoc[]>([]);
  const [activeFile, setActiveFile] = useState<CodeFileDoc | null>(null);
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit');

  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectLang, setNewProjectLang] = useState<string>('typescript');
  const [newFileName, setNewFileName] = useState('');

  const [aiAction, setAiAction] = useState<(typeof CODE_ACTIONS)[number]['id']>('generate');
  const [targetLang, setTargetLang] = useState<string>('python');
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [aiOutput, setAiOutput] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [lastLatency, setLastLatency] = useState<number | null>(null);
  const [lastTps, setLastTps] = useState<number | null>(null);

  const [models, setModels] = useState<HFModelSummary[]>([]);
  const [activeModelId, setActiveModelId] = useState<string>(settings.defaultCodeModel || '');
  const [maxTokens, setMaxTokens] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('tgai_code_max_tokens_v1'));
      return Number.isFinite(saved) && saved >= 0 ? Math.round(saved) : 0;
    } catch {
      return 0;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('tgai_code_max_tokens_v1', String(maxTokens));
    } catch {
      // ignore storage errors
    }
  }, [maxTokens]);
  const [loadingCoder, setLoadingCoder] = useState(false);
  const [snap, setSnap] = useState<RuntimeSnapshot>(localRuntime.getSnapshot());
  const [colabState, setColabState] = useState<ColabState>(colabClient.getState());

  useEffect(() => localRuntime.subscribe(setSnap), []);
  useEffect(() => {
    const unsub = colabClient.subscribe(setColabState);
    if (colabClient.getState().connected) {
      void colabClient.refreshStatus();
    }
    return unsub;
  }, []);

  useEffect(() => {
    const list = getLocalCodeProjects();
    setProjects(list);
    if (list.length > 0) setActiveProject(list[0]);
  }, []);

  useEffect(() => {
    if (!activeProject) {
      setFiles([]);
      setActiveFile(null);
      return;
    }
    const list = getLocalCodeFiles(activeProject.id);
    setFiles(list);
    setActiveFile(list[0] || null);
  }, [activeProject?.id]);

  useEffect(() => {
    fetchBrowserRunnableModels({ task: 'text-generation', limit: 24 })
      .then((list) => {
        const tg = list.filter((m) => m.compatibility.browserRunnable && m.compatibility.browserTask === 'text-generation');
        setModels(tg);
        if (!activeModelId && tg.length > 0) {
          const cached = localRuntime.getCachedIndex().find((c) => c.task === 'text-generation');
          setActiveModelId(cached?.modelId || tg[0].id);
        }
      })
      .catch(() => setModels([]));
  }, []);

  const handleCreateProject = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim()) return;
    const now = new Date().toISOString();
    const id = `proj_${Date.now()}`;
    const extMap: Record<string, string> = {
      python: 'py', javascript: 'js', typescript: 'ts', html: 'html', css: 'css',
      java: 'java', c: 'c', cpp: 'cpp', csharp: 'cs', php: 'php', kotlin: 'kt',
      swift: 'swift', go: 'go', rust: 'rs', sql: 'sql', bash: 'sh',
    };
    const proj: CodeProjectDoc = {
      id,
      ownerId: 'local',
      name: newProjectName.trim(),
      language: newProjectLang,
      fileCount: 1,
      createdAt: now,
      updatedAt: now,
    };
    const initFile: CodeFileDoc = {
      id: `f_${Date.now()}`,
      ownerId: 'local',
      projectId: id,
      path: `main.${extMap[newProjectLang] || 'txt'}`,
      language: newProjectLang,
      content: '',
      updatedAt: now,
    };
    const nextProjects = [proj, ...projects];
    setProjects(nextProjects);
    saveLocalCodeProjects(nextProjects);
    saveLocalCodeFiles(id, [initFile]);
    setActiveProject(proj);
    setFiles([initFile]);
    setActiveFile(initFile);
    setNewProjectName('');
    setStatusMsg(`"${proj.name}" yerel olarak oluşturuldu.`);
  };

  const handleAddFile = () => {
    if (!activeProject || !newFileName.trim()) return;
    const doc: CodeFileDoc = {
      id: `f_${Date.now()}`,
      ownerId: 'local',
      projectId: activeProject.id,
      path: newFileName.trim(),
      language: activeProject.language,
      content: '',
      updatedAt: new Date().toISOString(),
    };
    const nextFiles = [...files, doc];
    setFiles(nextFiles);
    setActiveFile(doc);
    saveLocalCodeFiles(activeProject.id, nextFiles);
    const nextProjects = projects.map((p) => (p.id === activeProject.id ? { ...p, fileCount: nextFiles.length, updatedAt: new Date().toISOString() } : p));
    setProjects(nextProjects);
    saveLocalCodeProjects(nextProjects);
    setNewFileName('');
  };

  const handleSaveActiveFile = () => {
    if (!activeProject || !activeFile) return;
    const updated = { ...activeFile, updatedAt: new Date().toISOString() };
    const nextFiles = files.map((f) => (f.id === activeFile.id ? updated : f));
    setFiles(nextFiles);
    setActiveFile(updated);
    saveLocalCodeFiles(activeProject.id, nextFiles);
    setStatusMsg(`"${activeFile.path}" tarayıcı belleğine kaydedildi.`);
  };

  const handleDeleteFile = (fileId: string) => {
    if (!activeProject) return;
    const next = files.filter((f) => f.id !== fileId);
    setFiles(next);
    setActiveFile(next[0] || null);
    saveLocalCodeFiles(activeProject.id, next);
  };

  const handleDeleteProject = () => {
    if (!activeProject) return;
    const next = projects.filter((p) => p.id !== activeProject.id);
    setProjects(next);
    saveLocalCodeProjects(next);
    setActiveProject(next[0] || null);
  };

  const handleExportZip = async () => {
    if (!activeProject || files.length === 0) return;
    setStatusMsg('ZIP arşivi hazırlanıyor...');
    try {
      const res = await fetch('/api/code/export-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: activeProject.name,
          files: files.map((f) => ({ path: f.path, content: f.content })),
        }),
      });
      if (!res.ok) throw new Error('ZIP dışa aktarma hatası.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${activeProject.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMsg('ZIP paketi indirildi.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'ZIP indirilemedi.');
    }
  };

  const colabActiveModel = colabState.connected ? colabState.lastStatus?.active_model || '' : '';
  const colabGpuName =
    colabState.lastStatus?.hardware?.gpu_name || colabState.lastStatus?.device || 'GPU';
  const useColab = Boolean(colabActiveModel && colabState.preferForChat);
  const colabOptionValue = colabActiveModel ? `${COLAB_OPTION_PREFIX}${colabActiveModel}` : '';
  const dropdownValue = useColab ? colabOptionValue : activeModelId;
  const effectiveCanRun = Boolean(useColab ? colabActiveModel : activeModelId);

  const handleLoadCoderModel = async (modelId: string, quantization: '4bit' | 'fp16') => {
    if (!colabState.connected || loadingCoder) return;
    setLoadingCoder(true);
    try {
      await colabClient.loadModel({ modelId, quantization });
      setStatusMsg(`${modelId} (${quantization.toUpperCase()}) Colab GPU üzerinde yükleniyor...`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Kodlama modeli yüklenemedi.');
    } finally {
      setLoadingCoder(false);
    }
  };

  const handleRunAi = async () => {
    if (running || !effectiveCanRun) return;
    const actionLabel = CODE_ACTIONS.find((a) => a.id === aiAction)?.label || aiAction;
    const codeContext = activeFile?.content
      ? `\n\nDosya (${activeFile.path}):\n\`\`\`${activeFile.language}\n${activeFile.content}\n\`\`\``
      : '';
    const fullPrompt = `${actionLabel} işlemi (${CODING_LANGUAGE_LABELS[activeFile?.language || newProjectLang] || newProjectLang}${
      aiAction === 'convert' ? ` -> ${CODING_LANGUAGE_LABELS[targetLang] || targetLang}` : ''
    }).\n${prompt}${codeContext}`;
    const sysPrompt = buildEffectiveSystemPrompt(
      'Uzman yazılım mühendisi olarak çalış. Kısa Türkçe açıklama ve eksik bırakılmamış, üretime hazır temiz kod blokları üret.',
      'tr',
    );

    setRunning(true);
    setAiOutput('');
    setStatusMsg(null);
    setLastTps(null);

    try {
      if (useColab) {
        let raw = '';
        const res = await colabClient.streamChat({
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: fullPrompt },
          ],
          systemPrompt: sysPrompt,
          temperature: 0.25,
          topP: 0.9,
          maxTokens: maxTokens > 0 ? maxTokens : null,
          repetitionPenalty: 1.05,
          enableThinking: false,
          responseLanguage: 'tr',
          onDelta: (d) => {
            raw += d;
            setAiOutput(stripThinkingOutput(raw, true).text);
          },
        });
        const finalClean = stripThinkingOutput(res.finalText || raw, true).text;
        setAiOutput(finalClean || 'Yanıt boş döndü. Tekrar deneyin veya başka bir kod modeli seçin.');
        setLastLatency(res.latencyMs);
        setStatusMsg(`Tamamlandı (Colab GPU · ${colabGpuName})`);
      } else {
        if (!(snap.activeModelId === activeModelId && snap.status === 'ready')) {
          const meta = models.find((m) => m.id === activeModelId);
          await localRuntime.loadModel({
            modelId: activeModelId,
            task: 'text-generation',
            dtype: meta?.compatibility.recommendedDtype || 'q4',
            devicePreference: settings.computePreference || 'auto',
          });
        }
        let raw = '';
        const res = await localRuntime.generate({
          modelId: activeModelId,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: fullPrompt },
          ],
          maxNewTokens: maxTokens > 0 ? maxTokens : null,
          temperature: 0.25,
          onDelta: (d) => {
            raw += d;
            setAiOutput(stripThinkingOutput(raw, true).text);
          },
        });
        setAiOutput(stripThinkingOutput(res.finalText || raw, true).text);
        setLastLatency(res.latencyMs);
        setLastTps(res.tokensPerSec ?? null);
        setStatusMsg('Tamamlandı (Yerel)');
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Kodlama hatası.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col min-h-[calc(100vh-56px)]">
      <ExecutionStatusStrip
        activeModelId={useColab ? colabActiveModel : activeModelId || null}
        supportedTask="text-generation"
        status={
          useColab
            ? running
              ? 'running'
              : 'ready'
            : snap.downloadingModelId === activeModelId && snap.status === 'downloading'
              ? 'downloading'
              : snap.activeModelId === activeModelId
                ? snap.status
                : activeModelId
                  ? 'runnable'
                  : 'not_downloaded'
        }
        device={useColab ? null : snap.activeModelId === activeModelId ? snap.device : null}
        runtimeLabelOverride={useColab ? `Colab GPU (${colabGpuName})` : null}
        capabilities={capabilities}
        progress={
          useColab
            ? null
            : snap.downloadingModelId === activeModelId || snap.activeModelId === activeModelId
              ? snap.progress
              : null
        }
        lastResult={
          statusMsg ||
          (useColab
            ? `Colab GPU hazır (${(colabState.lastStatus?.quantization || 'GPU').toUpperCase()})`
            : null)
        }
        latencyMs={lastLatency}
        tokensPerSec={lastTps}
        onPauseDownload={
          !useColab && snap.downloadingModelId === activeModelId && snap.status === 'downloading'
            ? () => localRuntime.pauseDownload(activeModelId)
            : undefined
        }
      />

      <div className="p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-5 tg-fade-in">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">Kodlama Merkezi</h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              16 programlama dili, yerel dosya düzenleyici, sözdizimi renklendirme ve ZIP proje dışa aktarma.
            </p>
          </div>
          <div className="flex gap-2">
            {activeProject && (
              <>
                <button
                  onClick={() => void handleExportZip()}
                  disabled={files.length === 0}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white"
                >
                  <Download className="w-3.5 h-3.5" />
                  ZIP İndir
                </button>
                <button
                  onClick={handleDeleteProject}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Projeyi Sil
                </button>
              </>
            )}
          </div>
        </div>

        {/* Create Project Bar */}
        <form onSubmit={handleCreateProject} className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-4">
          <select
            value={activeProject?.id || ''}
            onChange={(e) => setActiveProject(projects.find((p) => p.id === e.target.value) || null)}
            className="px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] min-w-[180px]"
          >
            <option value="">Proje Seçin...</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({CODING_LANGUAGE_LABELS[p.language] || p.language})
              </option>
            ))}
          </select>

          <input
            type="text"
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            placeholder="Yeni proje adı"
            className="px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]"
          />
          <select
            value={newProjectLang}
            onChange={(e) => setNewProjectLang(e.target.value)}
            className="px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]"
          >
            {CODING_LANGUAGES.map((lang) => (
              <option key={lang} value={lang}>
                {CODING_LANGUAGE_LABELS[lang]}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <FolderPlus className="w-4 h-4" />
            Proje Oluştur
          </button>
        </form>

        {/* Workspace Split */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 space-y-3">
            {activeProject ? (
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0F172A]">
                  <div className="flex items-center gap-1 overflow-x-auto">
                    {files.map((f) => (
                      <div key={f.id} className="inline-flex items-center">
                        <button
                          onClick={() => setActiveFile(f)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono rounded-l border border-r-0 ${
                            activeFile?.id === f.id
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white dark:bg-[#111827] border-slate-300 dark:border-slate-700'
                          }`}
                        >
                          <FileCode2 className="w-3 h-3" />
                          {f.path}
                        </button>
                        <button
                          onClick={() => handleDeleteFile(f.id)}
                          className="px-1.5 py-1 text-xs rounded-r border border-slate-300 dark:border-slate-700 hover:text-rose-500"
                          title="Dosyayı sil"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newFileName}
                      onChange={(e) => setNewFileName(e.target.value)}
                      placeholder="yeni_dosya.ts"
                      className="w-32 px-2 py-1 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-transparent"
                    />
                    <button
                      onClick={handleAddFile}
                      className="p-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800"
                      title="Dosya ekle"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {activeFile && (
                  <>
                    <div className="flex items-center justify-between px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-xs">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setViewMode('edit')}
                          className={`px-2.5 py-1 rounded ${viewMode === 'edit' ? 'bg-slate-200 dark:bg-slate-800 font-medium' : 'text-slate-500'}`}
                        >
                          Düzenle
                        </button>
                        <button
                          onClick={() => setViewMode('preview')}
                          className={`px-2.5 py-1 rounded ${viewMode === 'preview' ? 'bg-slate-200 dark:bg-slate-800 font-medium' : 'text-slate-500'}`}
                        >
                          Renkli Önizleme
                        </button>
                      </div>
                      <button
                        onClick={handleSaveActiveFile}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white"
                      >
                        <Save className="w-3.5 h-3.5" />
                        Kaydet
                      </button>
                    </div>
                    {viewMode === 'edit' ? (
                      <textarea
                        value={activeFile.content}
                        onChange={(e) => setActiveFile({ ...activeFile, content: e.target.value })}
                        placeholder="Kodunuzu buraya yazın..."
                        spellCheck={false}
                        className="w-full h-[380px] p-4 font-mono text-xs leading-relaxed bg-[#F8FAFC] dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 focus:outline-none resize-y"
                      />
                    ) : (
                      <div className="h-[380px] overflow-auto bg-[#F8FAFC] dark:bg-[#0B1120] p-4">
                        <Highlight
                          theme={isDark ? themes.vsDark : themes.github}
                          code={activeFile.content || '// Boş dosya'}
                          language={activeFile.language || 'typescript'}
                        >
                          {({ className, style, tokens, getLineProps, getTokenProps }) => (
                            <pre className={`${className} text-xs font-mono leading-relaxed m-0`} style={{ ...style, background: 'transparent' }}>
                              {tokens.map((line, i) => (
                                <div key={i} {...getLineProps({ line })}>
                                  <span className="inline-block w-8 select-none text-slate-400 text-right pr-3 tabular-nums">
                                    {i + 1}
                                  </span>
                                  {line.map((token, key) => (
                                    <span key={key} {...getTokenProps({ token })} />
                                  ))}
                                </div>
                              ))}
                            </pre>
                          )}
                        </Highlight>
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-10 text-center text-sm text-slate-500">
                Yukarıdan yeni bir kodlama projesi oluşturun veya mevcut projeyi seçin.
              </div>
            )}
          </div>

          {/* AI Coding Assistant (Colab GPU or Local WebGPU/WASM) */}
          <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold">
                {useColab ? 'Kodlama Asistanı (Colab GPU)' : 'Yerel Kodlama Asistanı'}
              </h2>
              <select
                value={dropdownValue}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val.startsWith(COLAB_OPTION_PREFIX)) {
                    colabClient.setPreferForChat(true);
                  } else {
                    colabClient.setPreferForChat(false);
                    setActiveModelId(val);
                  }
                }}
                className="max-w-[230px] px-2 py-1 text-[11px] font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]"
              >
                {colabActiveModel && (
                  <optgroup label="Google Colab GPU (Bağlı)">
                    <option value={colabOptionValue}>
                      {colabActiveModel} [Colab · {(colabState.lastStatus?.quantization || 'GPU').toUpperCase()}]
                    </option>
                  </optgroup>
                )}
                <optgroup label="Yerel Tarayıcı (ONNX)">
                  {models.length === 0 && <option value={activeModelId}>{activeModelId || 'Model aranıyor...'}</option>}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>{m.id}</option>
                  ))}
                </optgroup>
              </select>
            </div>

            {colabState.connected && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-500">Ücretsiz Kod Modeli Yükle:</span>
                <button
                  type="button"
                  disabled={loadingCoder || Boolean(colabState.lastStatus?.is_loading)}
                  onClick={() => void handleLoadCoderModel('Qwen/Qwen2.5-Coder-7B-Instruct', '4bit')}
                  className="px-2 py-0.5 rounded bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 hover:bg-emerald-600/25 disabled:opacity-40 font-medium"
                >
                  Coder-7B (4-bit · En Güçlü)
                </button>
                <button
                  type="button"
                  disabled={loadingCoder || Boolean(colabState.lastStatus?.is_loading)}
                  onClick={() => void handleLoadCoderModel('Qwen/Qwen2.5-Coder-3B-Instruct', 'fp16')}
                  className="px-2 py-0.5 rounded bg-blue-600/15 text-blue-700 dark:text-blue-300 border border-blue-500/30 hover:bg-blue-600/25 disabled:opacity-40 font-medium"
                >
                  Coder-3B (FP16 · Hızlı)
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {CODE_ACTIONS.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => setAiAction(a.id)}
                    className={`px-2.5 py-1.5 text-xs rounded-md font-medium ${
                      aiAction === a.id
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
              <select
                value={maxTokens}
                onChange={(e) => setMaxTokens(Number(e.target.value))}
                className="px-2 py-1 text-[11px] font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
                title="Maksimum yanıt token sayısı (0 = Sınırsız)"
              >
                <option value={0}>Sınırsız (Tam Kod)</option>
                <option value={4096}>4096 token</option>
                <option value={8192}>8192 token</option>
                <option value={16384}>16384 token</option>
                <option value={32768}>32768 token</option>
              </select>
            </div>
            {aiAction === 'convert' && (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-500">Hedef dil:</span>
                <select
                  value={targetLang}
                  onChange={(e) => setTargetLang(e.target.value)}
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-transparent"
                >
                  {CODING_LANGUAGES.map((l) => (
                    <option key={l} value={l}>{CODING_LANGUAGE_LABELS[l]}</option>
                  ))}
                </select>
              </div>
            )}
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="İsteğinizi yazın (ör. REST API doğrulama middleware'i yaz)..."
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-transparent"
            />
            {running ? (
              <button
                onClick={() => (useColab ? colabClient.stopGeneration() : localRuntime.stop())}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-rose-600 hover:bg-rose-700 text-white min-h-[42px]"
              >
                <Square className="w-4 h-4" />
                Durdur
              </button>
            ) : (
              <button
                onClick={() => void handleRunAi()}
                disabled={!effectiveCanRun || (!prompt.trim() && !activeFile?.content)}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white min-h-[42px]"
              >
                {useColab
                  ? `Çalıştır (Colab GPU · ${maxTokens > 0 ? `${maxTokens} token` : 'Sınırsız'})`
                  : `Çalıştır (Yerel · ${maxTokens > 0 ? `${maxTokens} token` : 'Sınırsız'})`}
              </button>
            )}

            <div className="border-t border-slate-200 dark:border-slate-800 pt-3 flex-1 overflow-y-auto max-h-[360px]">
              {colabState.lastStatus?.is_loading && (
                <div className="mb-2 text-xs text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{colabState.lastStatus.message} ({colabState.lastStatus.progress}%)</span>
                </div>
              )}
              {aiOutput ? (
                <MarkdownRenderer content={aiOutput} isDark={isDark} />
              ) : (
                <p className="text-xs text-slate-500">
                  {useColab
                    ? `Kod çıktıları doğrudan bağlı Colab ${colabGpuName} GPU üzerinde sınırsız ve ücretsiz olarak üretilir.`
                    : 'Kod çıktıları doğrudan tarayıcınızda çalışan yerel ONNX modeli ile üretilir.'}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
