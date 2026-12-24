import { useEffect, useRef } from "react";

/** The kit's dialogs that are open, the last one on top. */
const open: object[] = [];

/** While `is` holds, this dialog is one of them. What it gives back says whether it is the one on top. */
export function useOnTop(is: boolean): () => boolean {
  const me = useRef({});
  useEffect(() => {
    if (!is) return;
    const mine = me.current;
    open.push(mine);
    return () => void open.splice(open.indexOf(mine), 1);
  }, [is]);
  return () => open.at(-1) === me.current;
}

/** Whether one of them lies over the page. Then a key such as Escape is not for what is under it. */
export const isUnderADialog = () => open.length > 0;
