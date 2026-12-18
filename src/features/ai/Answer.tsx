import { memo } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Streaming updates should not reparse earlier answers.
export const Answer = memo(function Answer({ text }: { text: string }) {
  return (
    <div className="ai-answer">
      <Markdown
        skipHtml
        disallowedElements={['img']}
        remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
        components={{
          a: ({ href, children }) => href && /^https?:\/\//i.test(href)
            ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
            : <>{children}</>,
          table: ({ children }) => <div className="ai-table"><table>{children}</table></div>,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});
