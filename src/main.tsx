import React from 'react';
import ReactDOM from 'react-dom/client';
import 'antd/dist/reset.css';
import './styles/index.css';
import { App } from './App';
import { installGlobalErrorLogging, logInfo } from './app/logger';

installGlobalErrorLogging();
logInfo('app', `界面启动 v${__APP_VERSION__}`);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
