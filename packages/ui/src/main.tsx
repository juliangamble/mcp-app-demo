import { render } from 'preact';
import { Panel } from './panel.js';
import { connectToHost } from './host.js';
import './styles.css';

const root = document.getElementById('root');
if (root) render(<Panel />, root);

void connectToHost();
