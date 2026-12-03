import handler from './store.js';

export default function webhook(req,res) {
  return handler(req,res,true);
}
