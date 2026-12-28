import React from 'react';
import { AlertTriangle, RefreshCw, ZoomIn } from 'lucide-react';
import { crossOriginFor, useQuestionImage } from '../hooks/useQuestionImage';

interface QuestionImageProps {
  url: string;
  theme: 'light' | 'dark';
  className?: string;
  imageClassName?: string;
  onZoom?: (src: string) => void;
}

/** Picture of a question, with a way to try again when it does not load. */
const QuestionImage: React.FC<QuestionImageProps> = ({ url, theme, className = '', imageClassName = '', onZoom }) => {
  const { src, failed, onError, retry } = useQuestionImage(url);
  const isLight = theme === 'light';

  if (failed) {
    return (
      <div data-testid="image-failed" className={`w-full p-4 border border-dashed rounded-lg text-xs flex flex-col items-center gap-2 ${
        isLight ? 'border-slate-300 bg-slate-100 text-slate-600' : 'border-slate-700 bg-slate-800/50 text-slate-400'
      } ${className}`}>
        <AlertTriangle className="w-6 h-6 text-orange-400" />
        <span>图片没有加载出来</span>
        <button type="button" onClick={retry} data-testid="image-retry" className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-medium transition-colors ${
          isLight ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50' : 'border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700'
        }`}>
          <RefreshCw className="w-3.5 h-3.5" /> 再试一次
        </button>
      </div>
    );
  }

  if (!src) {
    return (
      <div className={`w-80 max-w-full h-[100px] rounded-lg border flex items-center justify-center text-xs ${
        isLight ? 'border-slate-200 bg-slate-50 text-slate-500' : 'border-slate-700 bg-black/20 text-slate-400'
      } ${className}`}>
        图片加载中…
      </div>
    );
  }

  const image = (
    <img
      key={src}
      src={src}
      crossOrigin={crossOriginFor(src)}
      alt="题目配图"
      referrerPolicy="no-referrer"
      data-testid="question-image"
      className={`rounded-lg border h-auto max-w-full ${isLight ? 'border-slate-200 bg-white' : 'border-slate-700 bg-black/20'} ${
        onZoom ? 'hover:shadow-lg hover:opacity-90 transition-all' : ''
      } ${imageClassName}`}
      onError={onError}
    />
  );
  if (!onZoom) return <div className={className}>{image}</div>;

  return (
    <button type="button" className={`relative group block w-fit max-w-full cursor-zoom-in ${className}`} onClick={() => onZoom(src)} title="点击放大">
      {image}
      <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity bg-black/20 rounded-lg">
        <ZoomIn className="w-8 h-8 text-white drop-shadow-md" />
      </span>
    </button>
  );
};

export default QuestionImage;
