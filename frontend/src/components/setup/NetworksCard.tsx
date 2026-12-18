import React, { useState } from 'react';
import { changeLayout, type NetworkInfo, type NodeInfo } from '../../state/nodes';

interface NetworksCardProps {
  networks: NetworkInfo[];
  nodes: NodeInfo[];
  ports: string[];
}

export const NetworksCard: React.FC<NetworksCardProps> = ({ networks, nodes, ports }) => {
  const [error, setError] = useState<string | null>(null);
  const update = async (number: number, patch: Partial<NetworkInfo>) =>
    setError(await changeLayout(`/api/networks/${number}`, 'PATCH', patch));

  return (
    <details className="nk-card nk-networks">
      <summary>Networks and serial ports ({networks.length})</summary>
      <p className="nk-muted" style={{ fontSize: '13px', margin: '0 0 10px' }}>
        Each network has one gateway. Give a network its own serial port when its gateway is plugged into this computer.
        With no port chosen, the first network uses the port from Settings.
      </p>
      <div className="nk-table-wrap">
        <table className="nk-table">
          <thead>
            <tr>
              <th>Network name</th>
              <th>Gateway</th>
              <th>Nodes</th>
              <th>Gateway serial port</th>
            </tr>
          </thead>
          <tbody>
            {networks.map((network) => {
              const members = nodes.filter((n) => n.network === network.number);
              const gateway = members.find((n) => n.role === 'gateway');
              const options = network.serial_port && !ports.includes(network.serial_port) ? [network.serial_port, ...ports] : ports;
              return (
                <tr key={network.number}>
                  <td>
                    <input
                      key={network.name}
                      className="nk-input"
                      aria-label={`Name of network ${network.number}`}
                      defaultValue={network.name}
                      maxLength={80}
                      onBlur={(e) => e.target.value !== network.name && update(network.number, { name: e.target.value })}
                    />
                  </td>
                  <td>{gateway ? `Node ${gateway.number}` : 'None'}</td>
                  <td>{members.length}</td>
                  <td>
                    <select
                      className="nk-input"
                      aria-label={`Serial port of network ${network.number}`}
                      value={network.serial_port ?? ''}
                      onChange={(e) => update(network.number, { serial_port: e.target.value })}
                    >
                      <option value="">Not set</option>
                      {options.map((port) => (
                        <option key={port} value={port}>{port}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {error && <div className="nk-form-error" role="alert">{error}</div>}
    </details>
  );
};
