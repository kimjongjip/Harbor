import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { answerMarkdown, remarkAnswer } from "../../shared/answer-markdown";
import { katexOptions } from "../katex-options";
import "katex/dist/katex.min.css";

/** An AI's answer on the phone. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[
          [remarkGfm, { singleTilde: false }],
          remarkMath,
          remarkAnswer,
        ]}
        rehypePlugins={[[rehypeKatex, katexOptions]]}
        components={{
          a: ({ children }) => <span>{children}</span>,
          img: ({ alt }) => <span>[이미지: {alt}]</span>,
          // A table keeps its natural width and scrolls sideways on a phone;
          // each cell wraps only past a readable width (see mobile.css).
          table: ({ node: _node, ...props }) => (
            <div className="table-scroll">
              <table {...props} />
            </div>
          ),
          th: ({ node: _node, children, ...props }) => (
            <th {...props}>
              <span className="cell">{children}</span>
            </th>
          ),
          td: ({ node: _node, children, ...props }) => (
            <td {...props}>
              <span className="cell">{children}</span>
            </td>
          ),
        }}
      >
        {answerMarkdown(text)}
      </ReactMarkdown>
    </div>
  );
});
