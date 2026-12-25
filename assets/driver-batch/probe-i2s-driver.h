/* Exclusive access for a controller-only test. Keep codec and PA off the path. */
aic_i2s_ctrl *aic_i2s_native_loop_acquire(int index, i2s_callback *callback)
{
    if (!g_aic_i2s_native_inited || !callback || aic_i2s_native_check_index(index))
        return NULL;
    struct aic_i2s_native_sound *dev = &snd_dev[index];
    if (dev->tx_complete_cb || dev->rx_done_cb || dev->i2s.start_flag ||
        dev->i2s.callback || dev->replay_queue_len || dev->callback_arg)
        return NULL;
    *callback = aic_i2s_native_callback;
    return &dev->i2s;
}
