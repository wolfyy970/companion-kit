import { createContext, useContext } from "react";

/**
 * True for an app that is there and not shown: `FirstScreen` keeps it while another server is chosen. Its keys are not
 * the person's then, and what it would lay over the window isn't there: a dialog is outside of the app's own element.
 */
export const OutOfSight = createContext(false);
export const useOutOfSight = () => useContext(OutOfSight);
