// Legacy Word 97–2003 reader. The document bytes are parsed in the browser;
// only the version-pinned parser module is fetched from the CDN.
export async function readLegacyDoc(file,maxChars,progress=()=>{}) {
  progress('Читаем документ Word (.doc)…');
  const {toMarkdown}=await import('https://esm.sh/@mdgate/doc@0.6.26?bundle');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const markdown=await toMarkdown(bytes);
  const text=String(markdown||'').replace(/\r\n?/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
  if(!text) throw Error('В DOC не найден текст. Если документ защищён паролем, снимите защиту и загрузите его снова.');
  if(text.length>maxChars) throw Error('В документе слишком много текста. Разделите лекцию на части.');
  return {text,pages:0};
}
