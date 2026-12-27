import Notification from '../models/Notification.js';
import PushSubscription from '../models/PushSubscription.js';
import { getPushPublicKey, isValidSubscription } from '../services/pushService.js';

const LIST_LIMIT = 30;

export const getMyNotifications = async (req, res) => {
  try {
    const studentId = req.user.userId;
    const [items, unread] = await Promise.all([
      Notification.find({ studentId }).select('type title body url readAt createdAt').sort({ createdAt: -1 }).limit(LIST_LIMIT).lean(),
      Notification.countDocuments({ studentId, readAt: null }),
    ]);
    res.status(200).json({ items, unread });
  } catch (error) {
    console.error('[NOTIFICATIONS] Fetch error:', error);
    res.status(500).json({ error: 'Failed to load notifications' });
  }
};

export const markNotificationsRead = async (req, res) => {
  try {
    await Notification.updateMany({ studentId: req.user.userId, readAt: null }, { $set: { readAt: new Date() } });
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('[NOTIFICATIONS] Mark read error:', error);
    res.status(500).json({ error: 'Failed to update notifications' });
  }
};

export const getPushKey = async (req, res) => {
  try {
    res.status(200).json({ publicKey: await getPushPublicKey() });
  } catch (error) {
    console.error('[PUSH] Key error:', error);
    res.status(500).json({ error: 'Failed to load push key' });
  }
};

export const subscribePush = async (req, res) => {
  try {
    const { endpoint, keys } = req.body || {};
    if (!isValidSubscription({ endpoint, keys })) {
      return res.status(400).json({ error: 'Invalid push subscription' });
    }
    await PushSubscription.findOneAndUpdate(
      { endpoint },
      { studentId: req.user.userId, endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } },
      { upsert: true }
    );
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('[PUSH] Subscribe error:', error);
    res.status(500).json({ error: 'Failed to turn on notifications' });
  }
};

export const unsubscribePush = async (req, res) => {
  try {
    await PushSubscription.deleteOne({ endpoint: String(req.body?.endpoint || ''), studentId: req.user.userId });
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('[PUSH] Unsubscribe error:', error);
    res.status(500).json({ error: 'Failed to turn off notifications' });
  }
};
