import { createNavigationContainerRef } from '@react-navigation/native';

// Lets code outside screens (e.g. the share-intent listener) navigate.
export const navigationRef = createNavigationContainerRef();
