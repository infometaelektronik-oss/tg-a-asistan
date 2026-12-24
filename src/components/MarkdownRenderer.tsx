import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Highlight, themes } from 'prism-react-renderer';
import { Check, Copy } from 'lucide-react';

interface Props {
  content: string;
  isDark: boolean;
}

function CodeBlock({ code, language, isDark }: { code: string; language: string; isDark: boolean }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard denied
    }
  };

  return (
    <div className="my-3 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden bg-slate-50 dark:bg-[#0B1120]">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#111827] text-xs">
        <span className="font-mono text-slate-600 dark:text-slate-400">{language || 'text'}</span>
        <button
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Kopyalandı' : 'Kopyala'}</span>
        </button>
      </div>
      <div className="overflow-x-auto">
        <Highlight theme={isDark ? themes.vsDark : themes.github} code={code.trimEnd()} language={language || 'tsx'}>
          {({ className, style, tokens, getLineProps, getTokenProps }) => (
            <pre className={`${className} p-3 text-xs leading-relaxed font-mono m-0`} style={{ ...style, background: 'transparent' }}>
              {tokens.map((line, i) => (
                <div key={i} {...getLineProps({ line })}>
                  {line.map((token, key) => (
                    <span key={key} {...getTokenProps({ token })} />
                  ))}
                </div>
              ))}
            </pre>
          )}
        </Highlight>
      </div>
    </div>
  );
}

export function MarkdownRenderer({ content, isDark }: Props) {
  return (
    <div className="text-sm leading-relaxed text-slate-800 dark:text-slate-200 space-y-2.5 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children, ...props }) {
            const match = /language-(\w+)/.exec(className || '');
            const text = String(children).replace(/\n$/, '');
            if (match || text.includes('\n')) {
              return <CodeBlock code={text} language={match?.[1] || 'text'} isDark={isDark} />;
            }
            return (
              <code
                className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[12.5px] text-slate-900 dark:text-slate-100"
                {...props}
              >
                {children}
              </code>
            );
          },
          a({ href, children }) {
            const safeHref = href && (href.startsWith('https://') || href.startsWith('http://')) ? href : '#';
            return (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 dark:text-blue-400 underline underline-offset-2"
              >
                {children}
              </a>
            );
          },
          ul({ children }) {
            return <ul className="list-disc pl-5 space-y-1">{children}</ul>;
          },
          ol({ children }) {
            return <ol className="list-decimal pl-5 space-y-1">{children}</ol>;
          },
          h1({ children }) {
            return <h1 className="font-display text-lg font-semibold mt-3">{children}</h1>;
          },
          h2({ children }) {
            return <h2 className="font-display text-base font-semibold mt-3">{children}</h2>;
          },
          h3({ children }) {
            return <h3 className="font-display text-sm font-semibold mt-2">{children}</h3>;
          },
          table({ children }) {
            return (
              <div className="overflow-x-auto my-2 border border-slate-200 dark:border-slate-800 rounded">
                <table className="w-full text-xs text-left">{children}</table>
              </div>
            );
          },
          th({ children }) {
            return <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 font-semibold">{children}</th>;
          },
          td({ children }) {
            return <td className="px-3 py-2 border-b border-slate-100 dark:border-slate-800/60">{children}</td>;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
